import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient } from 'redis';
import { JOB_QUEUE, LEDGER_API_V1, WALLET_COMMANDS, queue } from '@openora/core/contracts';
import { DRIZZLE, moneyEquals } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import { promoRacePayout } from '@openora/core/promo/schema/gamification';
import { wallet, walletBalance } from '@openora/core/wallet/schema';
import {
  eventually,
  playEligibilityProjected,
  readJson,
  registerEligiblePlayer,
} from '../index.js';
import type { TestClient } from '../index.js';
import {
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newDepositScenario,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([
    {
      id: 'testing-rakeback-claim',
      path: fileURLToPath(new URL('../test-rakeback-claim-plugin.ts', import.meta.url)),
    },
  ]);
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;
const ledger = () => e2e.app.container.get(LEDGER_API_V1);

async function ok(res: Response) {
  expect(res.status, await res.clone().text()).toBe(200);
  return readJson(res);
}

async function balanceOf(userId: string, currency = 'USD') {
  const [row] = await db()
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .innerJoin(wallet, eq(wallet.id, walletBalance.walletId))
    .where(and(eq(wallet.userId, userId), eq(walletBalance.currency, currency)));
  return row?.amount ?? '0';
}

async function runJob(name: string) {
  const { id } = await e2e.app.container.get(JOB_QUEUE).enqueue(queue(name), {});
  const redis = createClient({ url: e2e.app.redisUrl });
  await redis.connect();
  try {
    await eventually(async () => (await redis.zScore(`bull:${name}:completed`, id)) !== null);
  } finally {
    redis.destroy();
  }
}

async function newGame() {
  const providerName = `studio-${randomUUID().slice(0, 8)}`;
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: providerName, name: 'Studio', isActive: true })
    .returning();
  const [created] = await db()
    .insert(game)
    .values({
      name: 'Promo Game',
      slug: `promo-${randomUUID()}`,
      providerId: provider!.id,
      aggregator: 'direct',
      isActive: true,
      reviewStatus: 'approved',
    })
    .returning();
  await backfillLedgerGames(db());
  return { gameId: created!.id, providerName };
}

type Table = Awaited<ReturnType<typeof newGame>>;

async function play(
  table: Table,
  userId: string,
  currency: string,
  stake: string,
  winAmount = '0',
) {
  const round = { ...table, userId, currency, externalRoundId: randomUUID() };
  const wager = { product: 'casino' as const, rtp: '0.9' };
  const bet = await ledger().bet({
    ...round,
    amount: stake,
    providerRefId: randomUUID(),
    wager,
  });
  if (bet.status === 'refused') {
    return bet;
  }
  if (winAmount !== '0') {
    await ledger().win({
      ...round,
      amount: winAmount,
      providerRefId: randomUUID(),
      isFinal: true,
    });
  } else {
    await ledger().closeRound(round);
  }
  return bet;
}

async function createOffer(currency: string, terms: Record<string, unknown> = {}) {
  return ok(
    await e2e.admin.post('/backoffice/promo/offers', {
      key: `bet-path-${randomUUID().slice(0, 8)}`,
      name: 'Deposit match',
      status: 'active',
      currency,
      allCurrencies: false,
      matchPercent: '100',
      maxGrantAmount: '1000',
      minDeposit: '10',
      requiresOptIn: true,
      terms: { wageringMultiplier: '1', expiryDays: 7, ...terms },
    }),
  );
}

async function bonusPlayer(terms: Record<string, unknown> = {}) {
  const scenario = await newDepositScenario(e2e);
  await eventually(() => playEligibilityProjected(e2e, scenario.userId));
  const offer = await createOffer(scenario.currency, terms);
  await ok(await scenario.client.post(`/promo/offers/${offer.id}/opt-in`));
  expect((await deliverWebhook(e2e, scenario.deposit({ amount: '100' }))).status).toBe(200);
  return { ...scenario, offer };
}

const grantsOf = (userId: string) =>
  db().select().from(promoGrant).where(eq(promoGrant.userId, userId));

const playerGrants = async (client: TestClient) =>
  (await ok(await client.get('/promo/grants?page=1&limit=50'))).items as {
    id: string;
    status: string;
  }[];

describe('bonus', () => {
  it('wagers an opted-in deposit grant through casino rounds to completion and converts once', async () => {
    const player = await bonusPlayer();
    const table = await newGame();
    const [grant] = await playerGrants(player.client);
    expect(grant!.status).toBe('active');

    for (let round = 0; round < 4; round += 1) {
      await play(table, player.userId, player.currency, '50', '50');
    }

    await eventually(async () => (await playerGrants(player.client))[0]!.status === 'completed');
    const funds = await balanceOf(player.userId, player.currency);
    expect(moneyEquals(funds, '200'), `cash after conversion ${funds}`).toBe(true);
    const entries = await ok(
      await player.client.get(`/promo/grants/${grant!.id}/entries?page=1&limit=100`),
    );
    expect(
      entries.items.filter((entry: { type: string }) => entry.type.includes('convert')),
    ).toHaveLength(1);
  });

  it('refuses a casino bet over the grant max bet and moves nothing', async () => {
    const player = await bonusPlayer({ maxBet: '10' });
    const table = await newGame();
    const before = await grantsOf(player.userId);

    expect(await play(table, player.userId, player.currency, '20')).toMatchObject({
      status: 'refused',
    });

    expect(moneyEquals(await balanceOf(player.userId, player.currency), '100')).toBe(true);
    expect(await grantsOf(player.userId)).toEqual(before);
    expect(await play(table, player.userId, player.currency, '10')).toMatchObject({
      status: 'applied',
    });
  });

  it('holds two grants at once and lets the player forfeit one and staff the other, each once', async () => {
    const funds = { rolloverBase: 'bonus_plus_linked', existingBalance: 'locked' };
    const terms = { funds, allowPlayerForfeit: true };
    const player = await bonusPlayer(terms);
    const second = await createOffer(player.currency, terms);
    await ok(await player.client.post(`/promo/offers/${second.id}/opt-in`));
    expect((await deliverWebhook(e2e, player.deposit({ amount: '100' }))).status).toBe(200);
    const both = await playerGrants(player.client);
    expect(both.map((grant) => grant.status)).toEqual(['active', 'active']);
    const [first, other] = both;

    await ok(await player.client.post(`/promo/grants/${first!.id}/forfeit`));
    expect((await player.client.post(`/promo/grants/${first!.id}/forfeit`)).status).toBe(409);
    const byStaff = () =>
      e2e.admin.post(`/backoffice/promo/grants/${other!.id}/forfeit`, {
        note: 'terms were breached by the player',
      });
    await ok(await byStaff());
    expect((await byStaff()).status).toBe(409);

    expect((await grantsOf(player.userId)).map((grant) => grant.status)).toEqual([
      'forfeited',
      'forfeited',
    ]);
  });
});

async function fundedPlayer(prefix: string) {
  const player = await registerEligiblePlayer(e2e, prefix);
  await db().transaction((tx) =>
    e2e.app.container.get(WALLET_COMMANDS).credit(tx, {
      userId: player.userId,
      amount: '1000',
      currency: 'USD',
      type: 'win',
      allowNewCurrency: true,
      allowNewWallet: true,
      providerRef: { providerName: 'fixture', providerRefId: randomUUID() },
    }),
  );
  return player;
}

async function configureRanks() {
  await ok(
    await e2e.admin.put('/backoffice/promo/ranks', {
      currency: 'USD',
      tiers: [
        {
          key: 'bronze',
          name: 'Bronze',
          wagerThreshold: '0',
          rakebackPercent: '1',
          dailyBonus: null,
          weeklyBonus: null,
          monthlyBonus: null,
          levelUpBonus: null,
          dailyBonusPercent: null,
        },
      ],
    }),
  );
  await ok(
    await e2e.admin.put('/backoffice/promo/ranks/config', {
      payoutCurrency: 'USD',
      eligibleProducts: ['casino'],
      rakebackEligibleProducts: ['casino'],
      rankChallengeEligibleProducts: ['casino'],
      rewards: {},
    }),
  );
}

const exclude = async (client: TestClient) =>
  ok(await client.post('/compliance/rg/self-exclusion', { isPermanent: true, confirm: true }));

describe('gamification', () => {
  beforeAll(configureRanks);

  it('moves rank progress and rakeback on a casino wager and pays one of two rakeback claims', async () => {
    const player = await fundedPlayer('gm-rakeback');
    const table = await newGame();
    const rankBefore = await ok(await player.client.get('/promo/ranks'));

    await play(table, player.userId, 'USD', '100');

    await eventually(
      async () =>
        JSON.stringify(await ok(await player.client.get('/promo/ranks'))) !==
        JSON.stringify(rankBefore),
    );
    expect(await ok(await player.client.get('/promo/ranks'))).toMatchObject({
      lifetimeWagered: expect.stringMatching(/^100(\.0+)?$/),
    });
    const claimRakeback = () =>
      player.client.post('/promo/rakeback/claim', { idempotencyKey: randomUUID() });
    const claims = await Promise.all([claimRakeback(), claimRakeback()]);
    const bodies = await Promise.all(claims.map((res) => res.text()));
    const funds = await balanceOf(player.userId);
    expect(moneyEquals(funds, '900.1'), `${funds} ${bodies.join(' | ')}`).toBe(true);
  });

  it('pays a race once at close and records nothing for a self-excluded player', async () => {
    const winner = await fundedPlayer('gm-race-win');
    const excluded = await fundedPlayer('gm-race-excluded');
    const table = await newGame();
    const race = await ok(
      await e2e.admin.post('/backoffice/promo/races', {
        name: 'Short race',
        currency: 'USD',
        startAt: new Date(Date.now() - 1_000).toISOString(),
        endAt: new Date(Date.now() + 6_000).toISOString(),
        prizePool: '30',
        positions: [
          { position: 1, prize: '20' },
          { position: 2, prize: '10' },
        ],
        eligibleProducts: ['casino'],
      }),
    );
    await play(table, excluded.userId, 'USD', '200');
    await play(table, winner.userId, 'USD', '100');
    await exclude(excluded.client);
    await eventually(() => playEligibilityProjected(e2e, excluded.userId));
    await eventually(async () => Date.now() > Date.parse(race.endAt));

    await runJob('promo-race-payout');
    await runJob('promo-race-payout');

    expect(moneyEquals(await balanceOf(winner.userId), '910')).toBe(true);
    const payouts = await db()
      .select()
      .from(promoRacePayout)
      .where(eq(promoRacePayout.raceId, race.id));
    expect(
      payouts
        .sort((a, b) => a.position - b.position)
        .map(({ userId, outcome }) => ({ userId, outcome })),
    ).toEqual([
      { userId: excluded.userId, outcome: 'restricted' },
      { userId: winner.userId, outcome: 'granted' },
    ]);
    expect((await winner.client.get(`/promo/races/${race.id}`)).status).toBe(200);
  });

  it('pays a streak milestone once, and nothing to a player who self-excluded before claiming', async () => {
    await ok(
      await e2e.admin.put('/backoffice/promo/streaks/config', {
        enabled: true,
        dailyMinWager: '50',
        eligibleProducts: ['casino'],
        rakebackMilestones: [],
        fixedRewards: [{ day: 1, amount: '15', rolloverMultiplier: '2', claimExpiryDays: 7 }],
      }),
    );
    const table = await newGame();
    const milestoneOf = async (client: TestClient): Promise<string | null> =>
      (await ok(await client.get('/promo/streaks'))).fixedRewards?.[0]?.grantId ?? null;
    const reach = async (prefix: string) => {
      const player = await fundedPlayer(prefix);
      await play(table, player.userId, 'USD', '60');
      await eventually(async () => (await milestoneOf(player.client)) !== null);
      return { ...player, milestoneGrantId: await milestoneOf(player.client) };
    };
    const player = await reach('gm-streak');

    const claim = () =>
      player.client.post('/promo/streaks/claim', { milestoneGrantId: player.milestoneGrantId });
    const claims = await Promise.all([claim(), claim()]);
    expect(claims.map((res) => res.status).filter((status) => status === 200)).toHaveLength(1);
    expect((await claim()).status).not.toBe(200);
    expect(
      (await grantsOf(player.userId)).filter((grant) => grant.source === 'streak'),
    ).toHaveLength(1);

    const excluded = await reach('gm-streak-excluded');
    await exclude(excluded.client);
    const refused = await excluded.client.post('/promo/streaks/claim', {
      milestoneGrantId: excluded.milestoneGrantId,
    });
    expect(refused.status !== 200 || (await readJson(refused)).outcome === 'restricted').toBe(true);
    expect(await grantsOf(excluded.userId)).toEqual([]);
  });

  it('claims a rank challenge tier once on the wager that reaches it', async () => {
    const ladder = await ok(await e2e.admin.get('/backoffice/promo/rank-challenge'));
    await ok(
      await e2e.admin.put('/backoffice/promo/rank-challenge', {
        version: ladder.version,
        currency: 'USD',
        tiers: [
          {
            key: 'first-100',
            name: 'First to 100',
            position: 0,
            wagerThreshold: '100',
            cashAmount: '25',
            physicalItem: null,
          },
        ],
      }),
    );
    const player = await fundedPlayer('gm-challenge');
    const late = await fundedPlayer('gm-challenge-late');
    const table = await newGame();

    await play(table, player.userId, 'USD', '100');
    await play(table, player.userId, 'USD', '100');
    await play(table, late.userId, 'USD', '100');

    await runJob('promo-rank-challenge-payout');
    await runJob('promo-rank-challenge-payout');

    const funds = await balanceOf(player.userId);
    expect(moneyEquals(funds, '825'), funds).toBe(true);
    expect(moneyEquals(await balanceOf(late.userId), '900')).toBe(true);
    const claims = await ok(await e2e.admin.get('/backoffice/promo/rank-challenge/claims'));
    expect(
      claims.filter((claim: { userId: string }) => claim.userId === player.userId),
    ).toHaveLength(1);
  });
});
