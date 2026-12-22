import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEDGER_API_V1, WALLET_COMMANDS } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions, moneyEquals } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { wallet, walletBalance } from '@openora/core/wallet/schema';
import { sportsbookSession } from '@openora/core/sportsbook/schema/betting';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  eventually,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';
import { mockSportsbookProviderState } from '../test-sportsbook-provider-plugin.js';

const PROVIDER = 'test-provider';
const PL_IP = '203.0.113.20';
const DE_IP = '203.0.113.10';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  const extra = ['test-geo-ip-plugin.ts', 'test-sportsbook-provider-plugin.ts'].map((file) => ({
    id: `testing-${file.replace(/^test-/, '').replace(/-plugin\.ts$/, '')}`,
    path: fileURLToPath(new URL(`../${file}`, import.meta.url)),
  }));
  e2e = await bootE2e({ plugins: [...(await loadExtensions()), ...extra] });
  admin = await asAdmin(e2e.app.app);
  const res = await admin.put('/backoffice/sportsbook/config', {
    enabled: true,
    currencies: [{ currency: 'USD', decimals: 2 }],
    blockedCountries: [],
    reserveTimeoutSeconds: 30,
    settlementGraceMinutes: 10,
    sessionTtlMinutes: 60,
  });
  expect(res.status, await res.clone().text()).toBe(200);
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;
const ledger = () => e2e.app.container.get(LEDGER_API_V1);

async function balanceOf(userId: string) {
  const [row] = await db()
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .innerJoin(wallet, eq(wallet.id, walletBalance.walletId))
    .where(and(eq(wallet.userId, userId), eq(walletBalance.currency, 'USD')));
  return row?.amount ?? '0';
}

async function expectBalance(userId: string, amount: string) {
  const actual = await balanceOf(userId);
  expect(moneyEquals(actual, amount), `balance ${actual}, expected ${amount}`).toBe(true);
}

async function fundedPlayer(prefix: string, amount = '100') {
  const player = await registerEligiblePlayer(e2e, prefix);
  await db().transaction((tx) =>
    e2e.app.container.get(WALLET_COMMANDS).credit(tx, {
      userId: player.userId,
      amount,
      currency: 'USD',
      type: 'win',
      allowNewCurrency: true,
      allowNewWallet: true,
      providerRef: { providerName: 'fixture', providerRefId: randomUUID() },
    }),
  );
  await expectBalance(player.userId, amount);
  return player;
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
      name: 'Bet Path Game',
      slug: `bet-path-${randomUUID()}`,
      providerId: provider!.id,
      aggregator: 'direct',
      isActive: true,
      reviewStatus: 'approved',
    })
    .returning();
  await backfillLedgerGames(db());
  return { gameId: created!.id, providerName };
}

const launch = (client: TestClient, gameId: string, betAmount: string, ip = PL_IP) =>
  client.request('/gaming/rounds/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify({ gameId, currency: 'USD', betAmount }),
  });

describe('casino', () => {
  it('launches a game, debits the stake and ends the round with one payout even when ended twice', async () => {
    const player = await fundedPlayer('cas-launch');
    const { gameId } = await newGame();

    const res = await launch(player.client, gameId, '10');
    expect(res.status, await res.clone().text()).toBe(200);
    const { roundId, launchUrl } = await readJson(res);
    expect(launchUrl).toEqual(expect.any(String));
    await expectBalance(player.userId, '90');

    const first = await player.client.post(`/gaming/rounds/${roundId}/end`);
    expect(first.status, await first.clone().text()).toBe(200);
    const afterFirst = await balanceOf(player.userId);
    const second = await player.client.post(`/gaming/rounds/${roundId}/end`);
    expect(second.status).toBe(200);
    expect(moneyEquals((await readJson(second)).winAmount, (await readJson(first)).winAmount)).toBe(
      true,
    );
    await expectBalance(player.userId, afterFirst);
  });

  it('moves money once for a repeated bet, win and rollback callback', async () => {
    const player = await fundedPlayer('cas-callback');
    const { gameId, providerName } = await newGame();
    const base = {
      providerName,
      userId: player.userId,
      gameId,
      externalRoundId: randomUUID(),
      currency: 'USD',
      wager: { product: 'casino' as const },
    };
    const bet = { ...base, amount: '10', providerRefId: randomUUID() };
    const win = { ...base, amount: '15', providerRefId: randomUUID() };
    const reverse = { ...base, targetRefId: bet.providerRefId, providerRefId: randomUUID() };

    expect(await ledger().bet(bet)).toMatchObject({ status: 'applied' });
    expect(await ledger().bet(bet)).toMatchObject({ status: 'replayed' });
    await expectBalance(player.userId, '90');
    expect(await ledger().win(win)).toMatchObject({ status: 'applied' });
    expect(await ledger().win(win)).toMatchObject({ status: 'replayed' });
    await expectBalance(player.userId, '105');
    expect(await ledger().reverse(reverse)).toMatchObject({ status: 'applied' });
    expect(await ledger().reverse(reverse)).toMatchObject({ status: 'replayed' });
    await expectBalance(player.userId, '115');
  });

  it('refuses a stake over the balance on launch and on callback', async () => {
    const player = await fundedPlayer('cas-over', '5');
    const { gameId, providerName } = await newGame();

    const res = await launch(player.client, gameId, '10');
    expect(res.status, await res.clone().text()).toBe(400);
    expect(
      await ledger().bet({
        providerName,
        userId: player.userId,
        gameId,
        externalRoundId: randomUUID(),
        currency: 'USD',
        amount: '10',
        providerRefId: randomUUID(),
        wager: { product: 'casino' },
      }),
    ).toMatchObject({ status: 'refused', reason: 'insufficient_funds' });
    await expectBalance(player.userId, '5');
  });

  it('refuses a launch from a country the game is restricted in', async () => {
    const player = await fundedPlayer('cas-geo');
    const { gameId } = await newGame();
    const rule = await admin.put(`/compliance/game-geo-rules/${gameId}`, {
      countryCodes: ['DE'],
      reason: 'licence does not cover the country',
    });
    expect(rule.status, await rule.clone().text()).toBe(200);

    const blocked = await launch(player.client, gameId, '10', DE_IP);
    expect(blocked.status, await blocked.clone().text()).toBe(409);
    await expectBalance(player.userId, '100');
    expect((await launch(player.client, gameId, '10', PL_IP)).status).toBe(200);
  });

  it('refuses a launch and a bet callback for a self-excluded player', async () => {
    const player = await fundedPlayer('cas-excluded');
    const { gameId, providerName } = await newGame();
    const excluded = await player.client.post('/compliance/rg/self-exclusion', {
      isPermanent: true,
      confirm: true,
    });
    expect(excluded.status, await excluded.clone().text()).toBe(200);
    const bet = () =>
      ledger().bet({
        providerName,
        userId: player.userId,
        gameId,
        externalRoundId: randomUUID(),
        currency: 'USD',
        amount: '10',
        providerRefId: randomUUID(),
        wager: { product: 'casino' },
      });

    const res = await launch(player.client, gameId, '10');
    expect([401, 403, 409]).toContain(res.status);
    await eventually(async () => (await bet()).status === 'refused');
    const before = await balanceOf(player.userId);
    expect(await bet()).toMatchObject({ status: 'refused' });
    await expectBalance(player.userId, before);
  });
});

async function sessionFor(player: { client: TestClient; userId: string }) {
  const res = await player.client.request('/sportsbook/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': PL_IP },
    body: JSON.stringify({ currency: 'USD' }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  const [row] = await db()
    .select({ id: sportsbookSession.id })
    .from(sportsbookSession)
    .where(and(eq(sportsbookSession.userId, player.userId), isNull(sportsbookSession.revokedAt)));
  return row!.id;
}

const request = () => ({ provider: PROVIDER, providerTxId: `tx-${randomUUID()}` });

async function placed(sessionId: string, stake: string) {
  const providerBetId = `bet-${randomUUID()}`;
  const reserve = {
    ...request(),
    providerBetId,
    sessionId,
    currency: 'USD',
    stake,
    potentialPayout: String(Number(stake) * 2.5),
    legs: [{ eventId: 'event-1', startsAt: new Date(Date.now() + 3_600_000).toISOString() }],
  };
  const outcome = await ledger().sportsbook.reserve(reserve);
  return { providerBetId, reserve, outcome };
}

describe('sportsbook', () => {
  it('places, settles and cancels bets, moving money once per repeated callback', async () => {
    const player = await fundedPlayer('sb-place');
    const sessionId = await sessionFor(player);
    const { sportsbook } = ledger();

    const bet = await placed(sessionId, '10');
    expect(bet.outcome).toMatchObject({ status: 'applied' });
    expect(await sportsbook.reserve(bet.reserve)).toMatchObject({ status: 'replayed' });
    await expectBalance(player.userId, '90');
    const confirm = { ...request(), providerBetId: bet.providerBetId };
    expect(await sportsbook.confirm(confirm)).toMatchObject({ status: 'applied' });
    expect(await sportsbook.confirm(confirm)).toMatchObject({ status: 'replayed' });
    const settle = {
      ...request(),
      providerBetId: bet.providerBetId,
      result: 'won' as const,
      payout: '25',
    };
    expect(await sportsbook.settle(settle)).toMatchObject({ status: 'applied' });
    expect(await sportsbook.settle(settle)).toMatchObject({ status: 'replayed' });
    await expectBalance(player.userId, '115');

    const second = await placed(sessionId, '10');
    const cancel = {
      ...request(),
      providerBetId: second.providerBetId,
      reason: 'rejected' as const,
    };
    expect(await sportsbook.cancel(cancel)).toMatchObject({ status: 'applied' });
    expect(await sportsbook.cancel(cancel)).toMatchObject({ status: 'replayed' });
    await expectBalance(player.userId, '115');

    const over = await placed(sessionId, '1000');
    expect(over.outcome).toMatchObject({ status: 'refused', reason: 'insufficient_funds' });
    await expectBalance(player.userId, '115');
  });

  it('records a debt when a resettle takes back a payout the player already spent', async () => {
    const player = await fundedPlayer('sb-debt', '10');
    const sessionId = await sessionFor(player);
    const { sportsbook } = ledger();
    const bet = await placed(sessionId, '10');
    await sportsbook.confirm({ ...request(), providerBetId: bet.providerBetId });
    await sportsbook.settle({
      ...request(),
      providerBetId: bet.providerBetId,
      result: 'won',
      payout: '25',
    });
    await placed(sessionId, '20');
    await expectBalance(player.userId, '5');

    const reopen = { ...request(), providerBetId: bet.providerBetId };
    expect(await sportsbook.reopen(reopen)).toMatchObject({ status: 'applied' });
    expect(await sportsbook.reopen(reopen)).toMatchObject({ status: 'replayed' });
    await expectBalance(player.userId, '0');

    const res = await admin.get('/backoffice/sportsbook/debts?page=1&limit=100');
    expect(res.status, await res.clone().text()).toBe(200);
    const debts = (await readJson(res)).items.filter(
      (debt: { userId: string }) => debt.userId === player.userId,
    );
    expect(debts).toHaveLength(1);
    expect(JSON.stringify(debts[0])).toContain('"20');
  });

  it('revokes the live session and refuses a new bet once the player self-excludes', async () => {
    const player = await fundedPlayer('sb-excluded');
    const sessionId = await sessionFor(player);
    const excluded = await player.client.post('/compliance/rg/self-exclusion', {
      isPermanent: true,
      confirm: true,
    });
    expect(excluded.status, await excluded.clone().text()).toBe(200);

    await eventually(async () => mockSportsbookProviderState.revoked.includes(sessionId));
    const [row] = await db()
      .select({ revokedAt: sportsbookSession.revokedAt })
      .from(sportsbookSession)
      .where(eq(sportsbookSession.id, sessionId));
    expect(row?.revokedAt).not.toBeNull();
    expect((await placed(sessionId, '10')).outcome).toMatchObject({ status: 'refused' });
    await expectBalance(player.userId, '100');
  });
});
