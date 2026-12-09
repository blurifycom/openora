import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { userLimit } from '@openora/core/compliance/schema';
import type { MyRgHistoryEntry } from '@openora/core/audit/contract';
import {
  bootE2e,
  closeE2e,
  flushAudit,
  readJson,
  registerEligiblePlayer,
  type E2e,
} from '../index.js';

type Player = Awaited<ReturnType<typeof registerEligiblePlayer>>;
type LimitView = { id: Uuid; pendingKind: string | null };

let e2e: E2e;
let gameId: Uuid;

const db = () => e2e.app.container.get(DRIZZLE).db;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-reconciliation-config',
        path: fileURLToPath(new URL('../test-reconciliation-config-plugin.ts', import.meta.url)),
      },
    ],
  });
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `loss-routes-prov-${randomUUID()}`, name: 'Loss Routes', isActive: true })
    .returning();
  const [created] = await db()
    .insert(game)
    .values({
      name: 'Loss Routes Game',
      slug: `loss-routes-game-${randomUUID()}`,
      providerId: provider?.id ?? '',
      aggregator: 'loss-routes-e2e',
      isActive: true,
      reviewStatus: 'approved',
    })
    .returning();
  gameId = created?.id ?? '';
  await backfillLedgerGames(db());
}, 120_000);

afterAll(() => closeE2e(e2e));

async function funded(prefix: string): Promise<Player> {
  const player = await registerEligiblePlayer(e2e, prefix);
  const res = await player.client.post('/wallet/deposit', {
    amount: '100',
    currency: 'USD',
    idempotencyKey: randomUUID(),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return player;
}

const stake = ({ client }: Player, betAmount: string) =>
  client.post('/gaming/rounds/start', { gameId, currency: 'USD', betAmount });

async function setLoss(
  { client }: Player,
  amount: string,
  period: 'daily' | 'weekly' | 'monthly' = 'daily',
): Promise<LimitView> {
  const res = await client.put('/compliance/limits', {
    type: 'loss',
    period,
    amount,
    currency: 'USD',
    minutes: null,
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await readJson(res)) as LimitView;
}

const elapseCooldown = (limitId: Uuid) =>
  db()
    .update(userLimit)
    .set({ pendingEffectiveAt: sql`now() - interval '1 minute'` })
    .where(eq(userLimit.id, limitId));

describe('a loss limit set and changed through the player routes', () => {
  it('binds a lowered limit on the next stake and holds a raise until it is confirmed after the cool-down', async () => {
    const player = await funded('loss-route-change');
    const limit = await setLoss(player, '100');
    expect((await stake(player, '40')).status).toBe(200);

    await setLoss(player, '30');
    expect((await stake(player, '0.01')).status).toBe(409);

    const raised = await setLoss(player, '80');
    expect(raised.pendingKind).toBe('increase');
    expect((await stake(player, '0.01')).status).toBe(409);
    const early = await player.client.post(`/compliance/limits/${limit.id}/pending/confirm`);
    expect(early.status).toBe(409);
    expect((await stake(player, '0.01')).status).toBe(409);

    await elapseCooldown(limit.id);
    const confirmed = await player.client.post(`/compliance/limits/${limit.id}/pending/confirm`);
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    expect((await stake(player, '40')).status).toBe(200);
    expect((await stake(player, '0.01')).status).toBe(409);
  });

  it('refuses at the daily limit of a daily and weekly pair, and records the change in the history', async () => {
    const player = await funded('loss-route-pair');
    await setLoss(player, '20', 'daily');
    await setLoss(player, '30', 'weekly');

    expect((await stake(player, '20.01')).status).toBe(409);
    expect((await stake(player, '20')).status).toBe(200);
    const refused = await stake(player, '0.01');
    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      data: { reason: 'wager_limit_exceeded', limitType: 'loss', period: 'daily' },
    });

    const deposit = await player.client.post('/wallet/deposit', {
      amount: '10',
      currency: 'USD',
      idempotencyKey: randomUUID(),
    });
    expect(deposit.status, await deposit.clone().text()).toBe(200);

    await flushAudit(e2e.app);
    const history = await player.client.get('/audit/me/rg-history?limit=50');
    const { items } = (await readJson(history)) as { items: MyRgHistoryEntry[] };
    expect(items.filter(({ type }) => type === 'loss').length).toBeGreaterThanOrEqual(2);
  });

  it('rejects a zero or negative stake without touching the balance', async () => {
    const player = await funded('loss-route-amount');
    await setLoss(player, '50');

    for (const amount of ['0', '-1']) {
      expect((await stake(player, amount)).status).toBe(400);
    }
    const wallet = await player.client.get('/wallet/balance');
    expect(wallet.status).toBe(200);
    expect((await stake(player, '50')).status).toBe(200);
  });
});

describe('a loss limit and another player or no session', () => {
  it('does not let another player read, remove or lift a loss limit', async () => {
    const owner = await funded('loss-owner');
    const limit = await setLoss(owner, '10');
    const other = await funded('loss-other');

    const listed = (await readJson(await other.client.get('/compliance/limits'))) as LimitView[];
    expect(listed.map(({ id }) => id)).not.toContain(limit.id);
    const deleted = await other.client.del(`/compliance/limits/${limit.id}`);
    expect(deleted.status).toBe(403);
    const confirmed = await other.client.post(`/compliance/limits/${limit.id}/pending/confirm`);
    expect(confirmed.status).toBe(403);
    const adminRoute = await other.client.put(`/compliance/players/${owner.userId}/limits`, {
      type: 'loss',
      period: 'daily',
      amount: '100000',
      currency: 'USD',
      minutes: null,
      reason: 'raise the limit',
      confirm: true,
    });
    expect(adminRoute.status).toBe(403);

    expect((await stake(owner, '10.01')).status).toBe(409);
    expect((await stake(other, '60')).status).toBe(200);
  });

  it('refuses a stake and a limit change without a session', async () => {
    const anonymousStake = await e2e.app.app.request('/gaming/rounds/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gameId, currency: 'USD', betAmount: '1' }),
    });
    const anonymousLimit = await e2e.app.app.request('/compliance/limits', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'loss',
        period: 'daily',
        amount: '1',
        currency: 'USD',
        minutes: null,
      }),
    });

    expect(anonymousStake.status).toBe(401);
    expect(anonymousLimit.status).toBe(401);
  });
});
