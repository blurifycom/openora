import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, like } from 'drizzle-orm';
import { JOB_QUEUE, queue, type Uuid } from '@openora/core/contracts';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { backfillLedgerGames } from '@openora/core/casino/seed/gaming';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { backfillRgLimits } from '@openora/core/compliance/seed';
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

async function setLossLimit({ client }: Player, amount: string) {
  const res = await client.put('/compliance/limits', {
    type: 'loss',
    period: 'daily',
    amount,
    currency: 'USD',
    minutes: null,
  });
  expect(res.status, await res.clone().text()).toBe(200);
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
  it('refuses the stake past the limit as a wager_limit_exceeded naming the loss limit', async () => {
    const capped = await funded('loss-capped');
    await setLossLimit(capped, '50');

    const first = await stake(capped, '50');
    expect(first.status, await first.clone().text()).toBe(200);
    const refused = await stake(capped, '0.01');

    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      data: {
        reason: 'wager_limit_exceeded',
        limitType: 'loss',
        period: 'daily',
        currency: 'USD',
      },
    });
  });

  it('leaves a player without a limit free to stake past another player limit', async () => {
    const capped = await funded('loss-other-capped');
    await setLossLimit(capped, '10');
    const free = await funded('loss-free');

    expect((await stake(free, '60')).status).toBe(200);
    expect((await stake(capped, '10.01')).status).toBe(409);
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
