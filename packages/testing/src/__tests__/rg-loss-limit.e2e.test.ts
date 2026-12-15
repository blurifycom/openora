import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, like, sql } from 'drizzle-orm';
import { JOB_QUEUE, queue, type Uuid } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { backfillRgLimits } from '@openora/core/compliance/seed';
import { userLimit } from '@openora/core/compliance/schema';
import { ledgerRgLimits } from '@openora/core/wallet/seed';
import {
  ledgerUserLimit,
  walletJobRun,
  walletReconciliationFinding,
} from '@openora/core/wallet/schema';
import {
  bootE2e,
  closeE2e,
  eventually,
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
    .values({ slug: `loss-prov-${randomUUID()}`, name: 'Loss Provider', isActive: true })
    .returning();
  const [created] = await db()
    .insert(game)
    .values({
      name: 'Loss Game',
      slug: `loss-game-${randomUUID()}`,
      providerId: provider?.id ?? '',
      aggregator: 'loss-e2e',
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

async function setLossLimit({ client }: Player, amount: string): Promise<LimitView> {
  const res = await client.put('/compliance/limits', {
    type: 'loss',
    period: 'daily',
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

async function balanceOf({ client }: Player): Promise<number> {
  const res = await client.get('/wallet/balance');
  expect(res.status).toBe(200);
  return Number(((await readJson(res)) as { balance: string }).balance);
}

const projectedLoss = (userId: Uuid) =>
  db()
    .select({ limitId: ledgerUserLimit.limitId })
    .from(ledgerUserLimit)
    .where(and(eq(ledgerUserLimit.userId, userId), eq(ledgerUserLimit.type, 'loss')));

const dropProjectedLoss = (userId: Uuid) =>
  db()
    .delete(ledgerUserLimit)
    .where(and(eq(ledgerUserLimit.userId, userId), eq(ledgerUserLimit.type, 'loss')));

async function reconcile(): Promise<void> {
  const runId = randomUUID();
  await e2e.app.container.get(JOB_QUEUE).enqueue(queue('wallet-reconciliation'), { runId });
  await eventually(async () => {
    const [run] = await db()
      .select({ status: walletJobRun.status })
      .from(walletJobRun)
      .where(eq(walletJobRun.runId, runId));
    return run !== undefined && run.status !== 'running';
  });
}

describe('a loss limit on the round start route', () => {
  it('refuses the stake past the limit and leaves another player free to stake', async () => {
    const capped = await funded('loss-capped');
    await setLossLimit(capped, '50');
    const free = await funded('loss-free');

    const first = await stake(capped, '50');
    expect(first.status, await first.clone().text()).toBe(200);
    const cappedBefore = await balanceOf(capped);
    const refused = await stake(capped, '0.01');

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      data: { reason: 'wager_limit_exceeded', limitType: 'loss', period: 'daily' },
    });
    expect(await balanceOf(capped)).toBe(cappedBefore);
    const freeBefore = await balanceOf(free);
    expect((await stake(free, '60')).status).toBe(200);
    expect(await balanceOf(free)).toBe(freeBefore - 60);
  });

  it('takes a deposit from a player at the loss limit', async () => {
    const capped = await funded('loss-deposit');
    await setLossLimit(capped, '20');
    expect((await stake(capped, '20')).status).toBe(200);
    const before = await balanceOf(capped);

    const deposit = await capped.client.post('/wallet/deposit', {
      amount: '10',
      currency: 'USD',
      idempotencyKey: randomUUID(),
    });

    expect(deposit.status, await deposit.clone().text()).toBe(200);
    expect(await balanceOf(capped)).toBe(before + 10);
  });

  it('does not let another player remove, lift or override a loss limit', async () => {
    const owner = await funded('loss-owner');
    const limit = await setLossLimit(owner, '10');
    const other = await funded('loss-other');

    expect((await other.client.del(`/compliance/limits/${limit.id}`)).status).toBe(403);
    expect((await other.client.post(`/compliance/limits/${limit.id}/pending/confirm`)).status).toBe(
      403,
    );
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
    expect(
      await db()
        .select({ amount: userLimit.amount, pendingKind: userLimit.pendingKind })
        .from(userLimit)
        .where(eq(userLimit.id, limit.id)),
    ).toEqual([{ amount: '10.000000000000000000', pendingKind: null }]);
  });

  it('binds a lowered limit at once and a raise or removal only once confirmed after cooldown', async () => {
    const player = await funded('loss-change');
    const limit = await setLossLimit(player, '100');
    expect((await stake(player, '40')).status).toBe(200);
    const afterStake = await balanceOf(player);

    await setLossLimit(player, '30');
    expect((await stake(player, '0.01')).status).toBe(409);
    expect(await balanceOf(player)).toBe(afterStake);

    expect((await setLossLimit(player, '80')).pendingKind).toBe('increase');
    expect((await stake(player, '0.01')).status).toBe(409);
    expect(await balanceOf(player)).toBe(afterStake);
    const early = await player.client.post(`/compliance/limits/${limit.id}/pending/confirm`);
    expect(early.status).toBe(409);
    expect(await readJson(early)).toMatchObject({ data: { reason: 'cooldown_not_elapsed' } });
    await elapseCooldown(limit.id);
    const raised = await player.client.post(`/compliance/limits/${limit.id}/pending/confirm`);
    expect(raised.status, await raised.clone().text()).toBe(200);
    expect((await stake(player, '40')).status).toBe(200);

    expect((await player.client.del(`/compliance/limits/${limit.id}`)).status).toBe(200);
    expect((await stake(player, '0.01')).status).toBe(409);
    await elapseCooldown(limit.id);
    const removed = await player.client.post(`/compliance/limits/${limit.id}/pending/confirm`);
    expect(removed.status, await removed.clone().text()).toBe(200);
    expect((await stake(player, '0.01')).status).toBe(200);
  });

  it('binds a loss limit a lagging projection dropped once the boot backfill runs', async () => {
    const healed = await funded('loss-backfill');
    await setLossLimit(healed, '5');
    await dropProjectedLoss(healed.userId);
    expect((await stake(healed, '6')).status).toBe(200);

    await backfillRgLimits(db(), ledgerRgLimits(db()));

    expect(await projectedLoss(healed.userId)).toHaveLength(1);
    expect((await stake(healed, '0.01')).status).toBe(409);
  });

  it('files a drift finding and re-projects a dropped loss limit on the reconciliation run', async () => {
    const drifted = await funded('loss-drift');
    await setLossLimit(drifted, '5');
    await dropProjectedLoss(drifted.userId);

    await reconcile();

    expect(
      await db()
        .select({ kind: walletReconciliationFinding.kind })
        .from(walletReconciliationFinding)
        .where(like(walletReconciliationFinding.externalId, `${drifted.userId}:%`)),
    ).toEqual([{ kind: 'rg_limits_drift' }]);
    expect(await projectedLoss(drifted.userId)).toHaveLength(1);
    expect((await stake(drifted, '5.01')).status).toBe(409);
  });
});

describe('a wager limit on the round start route', () => {
  it('refuses the stake past the wager limit and leaves the balance alone', async () => {
    const capped = await funded('wager-capped');
    const set = await capped.client.put('/compliance/limits', {
      type: 'wager',
      period: 'daily',
      amount: '50',
      currency: 'USD',
      minutes: null,
    });
    expect(set.status, await set.clone().text()).toBe(200);
    expect((await stake(capped, '50')).status).toBe(200);
    const before = await balanceOf(capped);

    const refused = await stake(capped, '0.01');

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      data: { reason: 'wager_limit_exceeded', limitType: 'wager', period: 'daily' },
    });
    expect(await balanceOf(capped)).toBe(before);
  });
});
