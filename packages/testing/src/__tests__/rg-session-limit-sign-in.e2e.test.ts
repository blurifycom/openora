import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, count, desc, eq, ne, sql } from 'drizzle-orm';
import { LEDGER_API_V1, type Uuid } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { backfillRgLimits } from '@openora/core/compliance/seed';
import { rgLimitVersion, userLimit } from '@openora/core/compliance/schema';
import { session, user } from '@openora/core/pam/schema/identity';
import { ledgerRgLimits } from '@openora/core/wallet/seed';
import {
  ledgerSessionLimit,
  wallet as wallet_,
  walletBalance,
  walletTransaction,
} from '@openora/core/wallet/schema';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  eventually,
  playEligibilityProjected,
  readJson,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';
import { sentSmsCodes } from './support/test-sms-plugin.js';

let e2e: E2e;
let gameId: Uuid;

const db = () => e2e.app.container.get(DRIZZLE).db;
const ledgerApi = () => e2e.app.container.get(LEDGER_API_V1);
const healAll = () => backfillRgLimits(db(), ledgerRgLimits(db()));
const healRecent = () =>
  backfillRgLimits(db(), ledgerRgLimits(db()), { changedSince: new Date(Date.now() - 60_000) });

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-sms',
        path: fileURLToPath(new URL('./support/test-sms-plugin.ts', import.meta.url)),
      },
    ],
  });
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `si-prov-${randomUUID()}`, name: 'SI Provider', isActive: true })
    .returning();
  const [created] = await db()
    .insert(game)
    .values({
      name: 'SI Game',
      slug: `si-game-${randomUUID()}`,
      providerId: provider?.id ?? '',
      aggregator: 'si-e2e',
      isActive: true,
      reviewStatus: 'approved',
    })
    .returning();
  gameId = created?.id ?? '';
  await backfillLedgerGames(db());
}, 120_000);

afterAll(() => closeE2e(e2e));

type Player = { client: TestClient; userId: Uuid; email: string };

async function player(prefix: string, minutes: number | null): Promise<Player> {
  const email = `${uniqueUsername(prefix)}@example.test`;
  const { client, userId } = await registerAndMaterializePlayer(e2e.app, { email });
  await eventually(() => playEligibilityProjected(e2e, userId));
  const deposit = await client.post('/wallet/deposit', {
    amount: '100',
    currency: 'USD',
    idempotencyKey: randomUUID(),
  });
  expect(deposit.status, await deposit.clone().text()).toBe(200);
  if (minutes !== null) {
    const limit = await client.put('/compliance/limits', {
      type: 'session',
      period: 'session',
      amount: null,
      currency: null,
      minutes,
    });
    expect(limit.status, await limit.clone().text()).toBe(200);
  }
  return { client, userId, email };
}

const stake = (client: TestClient) =>
  client.post('/gaming/rounds/start', { gameId, currency: 'USD', betAmount: '1' });

const providerBet = (userId: Uuid, ref = randomUUID()) =>
  ledgerApi().bet({
    providerName: 'si-prov',
    providerRefId: ref,
    userId,
    gameId,
    externalRoundId: randomUUID(),
    currency: 'USD',
    amount: '1',
    wager: { product: 'casino' },
  });

async function ledgerState(userId: Uuid) {
  const [wallet] = await db().select().from(wallet_).where(eq(wallet_.userId, userId));
  const walletId = wallet?.id ?? '';
  const balances = await db()
    .select({ currency: walletBalance.currency, amount: walletBalance.amount })
    .from(walletBalance)
    .where(eq(walletBalance.walletId, walletId));
  const [txs] = await db()
    .select({ n: count() })
    .from(walletTransaction)
    .where(eq(walletTransaction.walletId, walletId));
  return { balances, txs: txs?.n };
}

async function playFor(userId: Uuid, minutes: number) {
  const shift = sql`interval '1 minute' * ${minutes}`;
  await db()
    .update(session)
    .set({ createdAt: sql`${session.createdAt} - ${shift}` })
    .where(eq(session.userId, userId));
  await db()
    .update(rgLimitVersion)
    .set({ sessionStartedAt: sql`${rgLimitVersion.sessionStartedAt} - ${shift}` })
    .where(eq(rgLimitVersion.userId, userId));
  await db()
    .update(ledgerSessionLimit)
    .set({ startedAt: sql`${ledgerSessionLimit.startedAt} - ${shift}` })
    .where(eq(ledgerSessionLimit.userId, userId));
}

async function expireSignIns(userId: Uuid) {
  const ago = sql`now() - interval '1 second'`;
  await db().update(session).set({ expiresAt: ago }).where(eq(session.userId, userId));
  await db()
    .update(rgLimitVersion)
    .set({ sessionEndsAt: ago })
    .where(eq(rgLimitVersion.userId, userId));
  await db()
    .update(ledgerSessionLimit)
    .set({ endsAt: ago })
    .where(eq(ledgerSessionLimit.userId, userId));
}

async function keepOnlyLatestSignIn(userId: Uuid) {
  const [latest] = await db()
    .select({ id: session.id })
    .from(session)
    .where(eq(session.userId, userId))
    .orderBy(desc(session.createdAt))
    .limit(1);
  await db()
    .delete(session)
    .where(and(eq(session.userId, userId), ne(session.id, latest?.id ?? '')));
}

async function versionOf(userId: Uuid) {
  const [row] = await db().select().from(rgLimitVersion).where(eq(rgLimitVersion.userId, userId));
  return row?.version;
}

async function phoneSignIn(userId: Uuid) {
  const phone = `+4479${randomInt(10_000_000, 99_999_999)}`;
  await db()
    .update(user)
    .set({ phoneNumber: phone, phoneVerified: true })
    .where(eq(user.id, userId));
  const post = (path: string, body: Record<string, unknown>) =>
    e2e.app.app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  expect((await post('/identity/phone-login/request', { phone })).status).toBe(200);
  const code = sentSmsCodes(phone).at(-1);
  if (!code) {
    throw new Error('no sms code');
  }
  const verified = await post('/identity/phone-login/verify', { phone, code });
  expect(verified.status, await verified.clone().text()).toBe(200);
  const cookie = verified.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .join('; ');
  return cookie;
}

describe('session limit gate on a signed-in, signed-out and never-signed-in player', () => {
  it('accepts inside the limit, refuses past it with the ledger untouched', async () => {
    const p = await player('si-ab', 30);
    expect((await stake(p.client)).status).toBe(200);
    const before = await ledgerState(p.userId);

    await playFor(p.userId, 31);
    const refused = await stake(p.client);

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({ data: { limitType: 'session' } });
    expect(await ledgerState(p.userId)).toEqual(before);
    expect(await providerBet(p.userId)).toMatchObject({ status: 'refused', reason: 'limit' });
    expect(await ledgerState(p.userId)).toEqual(before);
  });

  it('refuses after expiry and the heal; win and reversal of an earlier bet still go through', async () => {
    const p = await player('si-dh', 30);
    const betRef = randomUUID();
    const round = randomUUID();
    const placed = await ledgerApi().bet({
      providerName: 'si-prov',
      providerRefId: betRef,
      userId: p.userId,
      gameId,
      externalRoundId: round,
      currency: 'USD',
      amount: '1',
      wager: { product: 'casino' },
    });
    expect(placed).toMatchObject({ status: 'applied' });
    const other = randomUUID();
    expect(await providerBet(p.userId, other)).toMatchObject({ status: 'applied' });

    await db()
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(session.userId, p.userId));
    await healRecent();

    expect(await providerBet(p.userId)).toMatchObject({ status: 'refused', reason: 'limit' });
    const win = await ledgerApi().win({
      providerName: 'si-prov',
      providerRefId: randomUUID(),
      userId: p.userId,
      gameId,
      externalRoundId: round,
      currency: 'USD',
      amount: '2',
    });
    expect(win).toMatchObject({ status: 'applied' });
    const rev = await ledgerApi().reverse({
      providerName: 'si-prov',
      providerRefId: randomUUID(),
      userId: p.userId,
      gameId,
      targetRefId: other,
    });
    expect(rev).toMatchObject({ status: 'applied' });
  });

  it('refuses a provider bet as soon as the player signs out, with no heal', async () => {
    const p = await player('si-so', 60);
    await keepOnlyLatestSignIn(p.userId);
    expect(await providerBet(p.userId)).toMatchObject({ status: 'applied' });
    const before = await ledgerState(p.userId);

    const out = await p.client.post('/identity/logout', {});
    expect(out.status, await out.clone().text()).toBe(200);

    expect(await providerBet(p.userId)).toMatchObject({ status: 'refused', reason: 'limit' });
    expect(await ledgerState(p.userId)).toEqual(before);
  });

  it('refuses a provider bet as soon as staff revoke every session, with no heal', async () => {
    const p = await player('si-ra', 60);
    expect(await providerBet(p.userId)).toMatchObject({ status: 'applied' });
    const admin = await asAdmin(e2e.app.app);

    const revoked = await admin.post('/identity/sessions/revoke-all', { userId: p.userId });
    expect(revoked.status, await revoked.clone().text()).toBe(200);

    expect(await providerBet(p.userId)).toMatchObject({ status: 'refused', reason: 'limit' });
  });

  it('refuses a provider bet once the last sign-in expires, before any heal', async () => {
    const p = await player('si-ex', 60);
    expect(await providerBet(p.userId)).toMatchObject({ status: 'applied' });

    await expireSignIns(p.userId);

    expect(await providerBet(p.userId)).toMatchObject({ status: 'refused', reason: 'limit' });
  });

  it('refuses a player who never signed in, then accepts after a phone sign-in', async () => {
    const p = await player('si-e', null);
    await db().delete(session).where(eq(session.userId, p.userId));
    await db()
      .insert(userLimit)
      .values({ userId: p.userId, type: 'session', period: 'session', minutes: 60 });
    await healAll();
    expect(await providerBet(p.userId)).toMatchObject({ status: 'refused', reason: 'limit' });

    const cookie = await phoneSignIn(p.userId);
    await eventually(async () => (await providerBet(p.userId)).status === 'applied');

    const res = await e2e.app.app.request('/gaming/rounds/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ gameId, currency: 'USD', betAmount: '1' }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  });

  it('phone sign-in restarts an elapsed clock', async () => {
    const p = await player('si-f', 30);
    await playFor(p.userId, 31);
    expect(await providerBet(p.userId)).toMatchObject({ status: 'refused', reason: 'limit' });

    await phoneSignIn(p.userId);

    await eventually(async () => (await providerBet(p.userId)).status === 'applied');
  });

  it('does not bump the version when the heal sees the same sign-in', async () => {
    const p = await player('si-i', 60);
    const v = await versionOf(p.userId);
    await healRecent();
    await healAll();
    await healRecent();
    expect(await versionOf(p.userId)).toBe(v);
  });

  it('leaves a player with no limit alone after sign-out and heal', async () => {
    const p = await player('si-j', null);
    await db().delete(session).where(eq(session.userId, p.userId));
    await healAll();
    expect(await providerBet(p.userId)).toMatchObject({ status: 'applied' });
  });

  it('refuses a stake with no session', async () => {
    const res = await e2e.app.app.request('/gaming/rounds/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gameId, currency: 'USD', betAmount: '1' }),
    });
    expect(res.status).toBe(401);
  });
});
