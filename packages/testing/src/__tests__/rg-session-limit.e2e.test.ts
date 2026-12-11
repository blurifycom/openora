import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { WALLET_COMMANDS, type Uuid } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { backfillRgLimits } from '@openora/core/compliance/seed';
import { rgLimitVersion } from '@openora/core/compliance/schema';
import { session } from '@openora/core/pam/schema/identity';
import { ledgerRgLimits } from '@openora/core/wallet/seed';
import { ledgerSessionLimit } from '@openora/core/wallet/schema';
import {
  asPlayer,
  bootE2e,
  closeE2e,
  eventually,
  playEligibilityProjected,
  readJson,
  registerAndMaterializePlayer,
  secretFromTotpUri,
  totpCode,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';

type Player = { client: TestClient; userId: Uuid; email: string };

let e2e: E2e;
let gameId: Uuid;

const db = () => e2e.app.container.get(DRIZZLE).db;

beforeAll(async () => {
  e2e = await bootE2e({ plugins: await loadExtensions() });
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `session-prov-${randomUUID()}`, name: 'Session Provider', isActive: true })
    .returning();
  const [created] = await db()
    .insert(game)
    .values({
      name: 'Session Game',
      slug: `session-game-${randomUUID()}`,
      providerId: provider?.id ?? '',
      aggregator: 'session-e2e',
      isActive: true,
      reviewStatus: 'approved',
    })
    .returning();
  gameId = created?.id ?? '';
  await backfillLedgerGames(db());
}, 120_000);

afterAll(() => closeE2e(e2e));

async function limitedPlayer(prefix: string, minutes: number): Promise<Player> {
  const email = `${uniqueUsername(prefix)}@example.test`;
  const { client, userId } = await registerAndMaterializePlayer(e2e.app, { email });
  await eventually(() => playEligibilityProjected(e2e, userId));
  const deposit = await client.post('/wallet/deposit', {
    amount: '100',
    currency: 'USD',
    idempotencyKey: randomUUID(),
  });
  expect(deposit.status, await deposit.clone().text()).toBe(200);
  const limit = await client.put('/compliance/limits', {
    type: 'session',
    period: 'session',
    amount: null,
    currency: null,
    minutes,
  });
  expect(limit.status, await limit.clone().text()).toBe(200);
  return { client, userId, email };
}

const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .filter((cookie) => !/;\s*max-age=0/i.test(cookie))
    .map((cookie) => cookie.split(';')[0] ?? '')
    .join('; ');

const stake = (client: TestClient) =>
  client.post('/gaming/rounds/start', { gameId, currency: 'USD', betAmount: '1' });

const providerBet = (userId: Uuid) =>
  db().transaction((tx) =>
    e2e.app.container
      .get(WALLET_COMMANDS)
      .debit(tx, { userId, amount: '1', currency: 'USD', type: 'bet' }),
  );

async function playFor(userId: Uuid, minutes: number): Promise<void> {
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

async function projectedStart(userId: Uuid): Promise<Date | null> {
  const [row] = await db()
    .select({ startedAt: ledgerSessionLimit.startedAt })
    .from(ledgerSessionLimit)
    .where(eq(ledgerSessionLimit.userId, userId));
  return row?.startedAt ?? null;
}

describe('a session time limit on the round start route', () => {
  it('refuses a stake once the time is up, still pays a win, and lets a new sign-in play', async () => {
    const player = await limitedPlayer('session-signin', 30);
    expect((await stake(player.client)).status).toBe(200);

    await playFor(player.userId, 31);
    const refused = await stake(player.client);

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      data: { reason: 'wager_limit_exceeded', limitType: 'session', period: 'session' },
    });
    await expect(
      db().transaction((tx) =>
        e2e.app.container
          .get(WALLET_COMMANDS)
          .credit(tx, { userId: player.userId, amount: '2', currency: 'USD', type: 'win' }),
      ),
    ).resolves.toMatchObject({ ok: true, moved: true });

    const refusedStart = await projectedStart(player.userId);
    const client = await asPlayer(e2e.app.app, { email: player.email });
    await eventually(async () => {
      const startedAt = await projectedStart(player.userId);
      return startedAt !== null && startedAt.getTime() > (refusedStart?.getTime() ?? 0);
    });

    expect((await stake(client)).status).toBe(200);
  });

  it('restarts the clock on a sign-in completed by a two-factor code', async () => {
    const player = await limitedPlayer('session-2fa', 30);
    const enable = await player.client.post('/identity/2fa/enable', {
      password: 'password1234',
      method: 'app',
    });
    expect(enable.status).toBe(200);
    const secret = secretFromTotpUri((await readJson(enable)).totpUri);
    expect(
      (await player.client.post('/identity/2fa/verify', { code: totpCode(secret) })).status,
    ).toBe(200);
    await playFor(player.userId, 31);
    await expect(providerBet(player.userId)).rejects.toMatchObject({
      data: { limitType: 'session' },
    });
    const refusedStart = await projectedStart(player.userId);

    const challenged = await e2e.app.app.request('/identity/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: player.email, password: 'password1234' }),
    });
    expect(challenged.status).toBe(200);
    const verified = await e2e.app.app.request('/identity/2fa/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieOf(challenged) },
      body: JSON.stringify({ code: totpCode(secret, Date.now() + 30_000) }),
    });
    expect(verified.status, await verified.clone().text()).toBe(200);

    await eventually(async () => {
      const startedAt = await projectedStart(player.userId);
      return startedAt !== null && startedAt.getTime() > (refusedStart?.getTime() ?? 0);
    });
    const restarted = await e2e.app.app.request('/gaming/rounds/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: cookieOf(verified) },
      body: JSON.stringify({ gameId, currency: 'USD', betAmount: '1' }),
    });
    expect(restarted.status, await restarted.clone().text()).toBe(200);
  });

  it('refuses a provider bet once the player signs out and the heal runs', async () => {
    const player = await limitedPlayer('session-signout', 30);
    await expect(providerBet(player.userId)).resolves.toMatchObject({ ok: true, moved: true });

    const { items } = (await readJson(await player.client.get('/identity/sessions/me'))) as {
      items: { id: Uuid; current: boolean }[];
    };
    for (const other of items.filter((item) => !item.current)) {
      expect(
        (await player.client.post('/identity/sessions/me/revoke', { id: other.id })).status,
      ).toBe(200);
    }
    expect((await player.client.post('/identity/logout')).status).toBe(200);
    await backfillRgLimits(db(), ledgerRgLimits(db()), {
      changedSince: new Date(Date.now() - 60_000),
    });

    await expect(providerBet(player.userId)).rejects.toMatchObject({
      data: { reason: 'wager_limit_exceeded', limitType: 'session', period: 'session' },
    });
  });
});
