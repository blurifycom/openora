import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { createCell, type GameAdapter } from '@openora/core/contracts';
import { eventOutbox, findOneOrThrow, moneyEquals } from '@openora/core/server';
import { walletReconciliationFinding, walletTransaction } from '@openora/core/wallet/schema';
import { promoGrant, promoWeight, promoWeightProfile } from '@openora/core/promo/schema/bonus';
import { createCasinoLedger, seedCasinoRound } from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { gameRound } from '../schema/index.js';
import { cancelRefusedRound } from '../service/round/cancel-refused-round.js';
import { reportUnansweredLaunches } from '../service/round/report-unanswered-launches.js';
import { GameLaunchRefusedError } from '../service/round/round.errors.js';
import { startRound } from '../service/round/start-round.js';
import type { GamingDeps } from '../service/shared/deps.js';

let testDb: TestDb;
let harness: ReturnType<typeof createCasinoLedger>;

beforeAll(async () => {
  testDb = await createTestDb();
  harness = createCasinoLedger(testDb);
});

afterAll(async () => testDb?.drop());

const db = () => testDb.drizzle.db;

function gamingWith(launchGame: GameAdapter['launchGame']): GamingDeps {
  return {
    drizzle: testDb.drizzle,
    events: harness.events,
    provider: { launchGame, endRound: async () => undefined },
    playEligibility: harness.playEligibility,
    walletCommands: harness.commands,
    identityReader: harness.identity,
    allowedThumbnailHosts: [],
  };
}

const refuses = async () => {
  throw new GameLaunchRefusedError();
};

async function stakeOn(deps: GamingDeps, amount = '10', cash = '100') {
  const seeded = await seedCasinoRound(testDb, cash);
  const { userId, gameId, currency } = seeded.base;
  const start = () => startRound(deps, { userId, gameId, currency, betAmount: amount });
  return { ...seeded, userId, start };
}

async function roundOf(userId: string) {
  const rounds = await db().select().from(gameRound).where(eq(gameRound.userId, userId));
  expect(rounds).toHaveLength(1);
  return findOneOrThrow(rounds, new Error('Missing round'));
}

const roundMoves = (roundId: string) =>
  db()
    .select({
      id: walletTransaction.id,
      type: walletTransaction.type,
      amount: walletTransaction.amount,
    })
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.providerName, 'internal'),
        eq(walletTransaction.externalRoundId, roundId),
      ),
    )
    .orderBy(walletTransaction.createdAt);

const findingsOf = (roundId: string) =>
  db()
    .select()
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.externalId, roundId));

const eventsOf = (topic: string, key: 'roundId' | 'transactionId', id: string) =>
  db()
    .select()
    .from(eventOutbox)
    .where(and(eq(eventOutbox.topic, topic), sql`${eventOutbox.payload}->>${key} = ${id}`));

async function expectBalance(balance: () => Promise<string | undefined>, amount: string) {
  const actual = (await balance()) ?? '0';
  expect(moneyEquals(actual, amount), `balance ${actual}, expected ${amount}`).toBe(true);
}

async function unansweredLaunch() {
  const launchGame = vi.fn(() => new Promise<never>(() => undefined));
  const deps = gamingWith(launchGame);
  const seeded = await stakeOn(deps);
  void seeded.start();
  await vi.waitFor(() => expect(launchGame).toHaveBeenCalled());
  return { ...seeded, deps, round: await roundOf(seeded.userId) };
}

describe('a launch the provider refuses', () => {
  it('refunds the stake once, cancels the round and answers with the refusal', async () => {
    const { userId, balance, start } = await stakeOn(gamingWith(refuses));

    await expect(start()).rejects.toMatchObject({
      name: 'GameLaunchRefusedError',
      data: { reason: 'launch_refused' },
    });

    const round = await roundOf(userId);
    expect(round.status).toBe('cancelled');
    expect(round.endedAt).not.toBeNull();
    expect(moneyEquals(round.betAmount, '0')).toBe(true);
    expect(moneyEquals(round.reversedAmount, '10')).toBe(true);
    const moves = await roundMoves(round.id);
    expect(moves.map(({ type }) => type)).toEqual(['bet', 'bet_reversal']);
    await expectBalance(balance, '100');
    expect(await eventsOf('gaming.round.ended', 'roundId', round.id)).toHaveLength(1);
    expect(
      await eventsOf('wallet.balance.changed', 'transactionId', String(moves[1]?.id)),
    ).toHaveLength(1);
    expect(await findingsOf(round.id)).toEqual([]);
  });

  it('moves money once when compensations of the same round race and repeat', async () => {
    const { deps, balance, round } = await unansweredLaunch();
    const [stake] = await roundMoves(round.id);
    const compensate = () =>
      cancelRefusedRound(deps, { ...round, stakeTransactionId: stake?.id ?? '' });

    const raced = await Promise.all([compensate(), compensate()]);
    const repeated = await compensate();

    expect(raced.filter(({ cancelled }) => cancelled)).toHaveLength(1);
    expect(repeated).toEqual({ cancelled: false });
    expect((await roundMoves(round.id)).map(({ type }) => type)).toEqual(['bet', 'bet_reversal']);
    await expectBalance(balance, '100');
    expect(await eventsOf('gaming.round.ended', 'roundId', round.id)).toHaveLength(1);
  });

  it('gives a stake drawn from bonus funds back to the bonus', async () => {
    const { userId, balance, start } = await stakeOn(gamingWith(refuses), '12', '5');
    const profile = findOneOrThrow(
      await db().insert(promoWeightProfile).values({ name: randomUUID() }).returning(),
      new Error('Missing seeded weight profile'),
    );
    await db().insert(promoWeight).values({
      profileId: profile.id,
      scope: 'product',
      scopeRef: 'casino',
      contributionPercent: '100',
    });
    const granted = await db().transaction((tx) =>
      harness.grants.grant(tx, {
        userId,
        currency: 'USD',
        amount: '10',
        source: 'deposit',
        sourceRef: randomUUID(),
        actor: { type: 'system' },
        terms: {
          wageringMultiplier: '2',
          expiryDays: 30,
          weightProfileId: profile.id,
          excludedProducts: [],
        },
      }),
    );
    if (!granted.ok) {
      throw new Error(`Grant refused: ${granted.reason}`);
    }

    await expect(start()).rejects.toBeInstanceOf(GameLaunchRefusedError);

    const [grant] = await db().select().from(promoGrant).where(eq(promoGrant.id, granted.grantId));
    expect(moneyEquals(String(grant?.bonusBalance), '10')).toBe(true);
    expect(grant?.status).toBe('active');
    await expectBalance(balance, '5');
  });
});

describe('a launch with no clear answer', () => {
  it('keeps the stake and files the round for staff', async () => {
    const timeout = new Error('socket hang up');
    const { userId, balance, start } = await stakeOn(
      gamingWith(async () => {
        throw timeout;
      }),
    );

    await expect(start()).rejects.toBe(timeout);

    const round = await roundOf(userId);
    expect(round.status).toBe('active');
    const moves = await roundMoves(round.id);
    expect(moves.map(({ type }) => type)).toEqual(['bet']);
    await expectBalance(balance, '90');
    const findings = await findingsOf(round.id);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: 'round_launch_unconfirmed',
      status: 'open',
      providerName: 'internal',
      currency: 'USD',
      transactionId: moves[0]?.id,
    });
    expect(moneyEquals(String(findings[0]?.amount), '10')).toBe(true);
  });

  it('files the round when the refund of a refused launch fails', async () => {
    const deps = gamingWith(refuses);
    const { userId, balance, start } = await stakeOn({
      ...deps,
      walletCommands: Object.assign(Object.create(deps.walletCommands), {
        credit: async () => ({ ok: false, reason: 'no_wallet' }),
      }),
    });

    await expect(start()).rejects.toMatchObject({ name: 'StakeRefundFailedError' });

    const round = await roundOf(userId);
    expect(round.status).toBe('active');
    await expectBalance(balance, '90');
    expect(await findingsOf(round.id)).toHaveLength(1);
  });
});

it('a launch the provider accepts leaves the stake on an active round', async () => {
  const launched = { launchUrl: 'https://game.test', token: 'token' };
  const { userId, balance, start } = await stakeOn(gamingWith(async () => launched));

  const answer = await start();

  const round = await roundOf(userId);
  expect(answer).toEqual({ roundId: round.id, ...launched });
  expect(round.status).toBe('active');
  expect(await roundMoves(round.id)).toHaveLength(1);
  await expectBalance(balance, '90');
  expect(await findingsOf(round.id)).toEqual([]);
});

describe('a launch the process never heard back from', () => {
  const inTheFuture = () => new Date(Date.now() + 60_000);

  it('is filed for staff once, with the stake kept and the round left active', async () => {
    const { deps, userId, balance, round } = await unansweredLaunch();
    expect(await findingsOf(round.id)).toEqual([]);

    await Promise.all([
      reportUnansweredLaunches(deps, { startedBefore: inTheFuture() }),
      reportUnansweredLaunches(deps, { startedBefore: inTheFuture() }),
    ]);
    const repeated = await reportUnansweredLaunches(deps, { startedBefore: inTheFuture() });

    expect(repeated).toEqual({ reported: 0 });
    const moves = await roundMoves(round.id);
    expect(moves.map(({ type }) => type)).toEqual(['bet']);
    const findings = await findingsOf(round.id);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: 'round_launch_unconfirmed',
      status: 'open',
      providerName: 'internal',
      currency: 'USD',
      transactionId: moves[0]?.id,
    });
    expect(moneyEquals(String(findings[0]?.amount), '10')).toBe(true);
    expect((await roundOf(userId)).status).toBe('active');
    await expectBalance(balance, '90');
  });

  it('is left alone while the provider may still answer', async () => {
    const { deps, round } = await unansweredLaunch();

    await reportUnansweredLaunches(deps, { startedBefore: round.startedAt });

    expect(await findingsOf(round.id)).toEqual([]);
    expect(await roundOf(round.userId)).toMatchObject({ launchHandledAt: null });
  });

  it('is filed on the next check when the first filing fails', async () => {
    const { deps, round } = await unansweredLaunch();
    const failing: GamingDeps = {
      ...deps,
      walletCommands: Object.assign(Object.create(deps.walletCommands), {
        reportUnconfirmedLaunch: async () => {
          throw new Error('database away');
        },
      }),
    };

    await reportUnansweredLaunches(failing, { startedBefore: inTheFuture() });
    expect(await findingsOf(round.id)).toEqual([]);
    await reportUnansweredLaunches(deps, { startedBefore: inTheFuture() });

    expect(await findingsOf(round.id)).toHaveLength(1);
  });

  it('keeps the stake when the provider refuses after the round was filed', async () => {
    const answer = createCell<(err: Error) => void>(() => undefined);
    const launchGame = vi.fn(() => new Promise<never>((_, reject) => answer.set(reject)));
    const deps = gamingWith(launchGame);
    const { userId, balance, start } = await stakeOn(deps);
    const started = start().catch((err: unknown) => err);
    await vi.waitFor(() => expect(launchGame).toHaveBeenCalled());
    const round = await roundOf(userId);
    await reportUnansweredLaunches(deps, { startedBefore: inTheFuture() });

    answer.get()(new GameLaunchRefusedError());

    expect(await started).toMatchObject({ name: 'StakeRefundFailedError' });
    expect((await roundMoves(round.id)).map(({ type }) => type)).toEqual(['bet']);
    await expectBalance(balance, '90');
    expect(await findingsOf(round.id)).toMatchObject([{ status: 'open' }]);
    expect((await roundOf(userId)).status).toBe('active');
  });

  it('is not filed when the provider accepted, refused or already failed the launch', async () => {
    const accepted = await stakeOn(
      gamingWith(async () => ({ launchUrl: 'https://game.test', token: 'token' })),
    );
    await accepted.start();
    const refused = await stakeOn(gamingWith(refuses));
    await expect(refused.start()).rejects.toBeInstanceOf(GameLaunchRefusedError);
    const timedOut = await stakeOn(
      gamingWith(async () => {
        throw new Error('socket hang up');
      }),
    );
    await expect(timedOut.start()).rejects.toThrow('socket hang up');

    const { reported } = await reportUnansweredLaunches(gamingWith(refuses), {
      startedBefore: inTheFuture(),
    });

    expect(reported).toBe(0);
    expect(await findingsOf((await roundOf(accepted.userId)).id)).toEqual([]);
    expect(await findingsOf((await roundOf(refused.userId)).id)).toEqual([]);
    expect(await findingsOf((await roundOf(timedOut.userId)).id)).toHaveLength(1);
  });

  it('ignores a round that was open before launches were tracked', async () => {
    const { base } = await seedCasinoRound(testDb, '100');
    const { userId, gameId, currency } = base;
    const [untracked] = await db()
      .insert(gameRound)
      .values({ userId, gameId, currency, betAmount: '10' })
      .returning();

    await reportUnansweredLaunches(gamingWith(refuses), { startedBefore: inTheFuture() });

    expect(await findingsOf(String(untracked?.id))).toEqual([]);
  });
});
