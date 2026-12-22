import { runReconciliationCycle } from '../service/reconciliation/run-reconciliation-cycle.js';
import { runLedgerInvariantCheck } from '../service/ledger-invariant/run-ledger-invariant-check.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import {
  walletDepositAddress,
  walletJobRun,
  walletReconciliationFinding,
  walletTransaction,
} from '../schema/index.js';
import {
  auditFor,
  balanceOf,
  eventsFor,
  ledgerOf,
  seedWallet,
  seedWalletAdmin,
  walletWorld,
} from '../../testing/wallet-flow-harness.js';

let db: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  db = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([db?.drop(), redis?.quit()]);
});

it('claims one concurrent reconciliation run, settles a stuck withdrawal and reports a missing deposit', async () => {
  const [{ walletId: withdrawalWallet }, { userId, walletId: depositWallet }] = await Promise.all([
    seedWallet(db, { USD: '2' }, { USD: '10' }),
    seedWallet(db),
  ]);
  const externalId = randomUUID();
  const transactionId = randomUUID();
  const missing = {
    kind: 'deposit' as const,
    amount: '5',
    currency: 'USD',
    address: randomUUID(),
    externalId: randomUUID(),
    txHash: randomUUID(),
  };
  await db.drizzle.db.insert(walletDepositAddress).values({
    userId,
    address: missing.address,
    currency: missing.currency,
    providerName: DEFAULT_PAYMENT_PROVIDER,
  });
  await db.drizzle.db.insert(walletTransaction).values({
    id: transactionId,
    walletId: withdrawalWallet,
    type: 'withdrawal',
    status: 'processing',
    amount: '8',
    balanceAfter: '2',
    currency: 'USD',
    direction: 'debit',
    providerName: DEFAULT_PAYMENT_PROVIDER,
    providerRefId: externalId,
    reviewedAt: new Date(Date.now() - 2 * 60 * 60_000),
  });
  const world = walletWorld(db, redis, {
    payment: {
      listTransactions: async () => [missing],
      getWithdrawalStatus: async (ref) =>
        ref === externalId ? { status: 'completed', txHash: 'settled-on-provider' } : null,
    },
  });
  const runId = randomUUID();
  const results = await Promise.all([
    runReconciliationCycle(world.reconciliation, runId),
    runReconciliationCycle(world.reconciliation, runId),
  ]);
  expect(results.filter(Boolean)).toEqual([{ runId }]);
  expect(
    await db.drizzle.db.select().from(walletJobRun).where(eq(walletJobRun.runId, runId)),
  ).toMatchObject([{ status: 'completed' }]);
  expect(
    (await ledgerOf(db, withdrawalWallet)).find(({ id }) => id === transactionId),
  ).toMatchObject({
    status: 'completed',
    txHash: 'settled-on-provider',
  });
  expect(await eventsFor(db, 'wallet.withdrawal.completed', transactionId)).toHaveLength(1);
  expect(moneyCompare(await balanceOf(db, withdrawalWallet), '2')).toBe(0);
  expect(
    await db.drizzle.db
      .select()
      .from(walletReconciliationFinding)
      .where(eq(walletReconciliationFinding.externalId, missing.externalId)),
  ).toMatchObject([{ kind: 'missing_deposit', runId }]);
  expect(await ledgerOf(db, depositWallet)).toHaveLength(1);
  expect(moneyCompare(await balanceOf(db, depositWallet), '10')).toBe(0);

  const cleanRunId = randomUUID();
  const clean = walletWorld(db, redis, { payment: { listTransactions: async () => [] } });
  await expect(runReconciliationCycle(clean.reconciliation, cleanRunId)).resolves.toEqual({
    runId: cleanRunId,
  });
  expect(
    await db.drizzle.db.select().from(walletJobRun).where(eq(walletJobRun.runId, cleanRunId)),
  ).toMatchObject([
    {
      status: 'completed',
      finishedAt: expect.any(Date),
      summary: { missingDeposit: 0, failedChecks: [] },
    },
  ]);
  expect(
    await db.drizzle.db
      .select()
      .from(walletReconciliationFinding)
      .where(eq(walletReconciliationFinding.runId, cleanRunId)),
  ).toHaveLength(0);
});

async function seedStuckSwap() {
  const account = await seedWallet(db, { USD: '2' }, { USD: '10' });
  const transactionId = randomUUID();
  await db.drizzle.db.insert(walletTransaction).values({
    id: transactionId,
    walletId: account.walletId,
    type: 'swap_out',
    status: 'processing',
    amount: '8',
    balanceAfter: '2',
    currency: 'USD',
    direction: 'debit',
    createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
  });
  return { ...account, transactionId };
}

const stuckSwapFindings = (transactionId: string) =>
  db.drizzle.db
    .select()
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.externalId, transactionId));

it('reports a stuck swap without refunding it and closes the finding after settlement', async () => {
  const { walletId, transactionId } = await seedStuckSwap();
  const world = walletWorld(db, redis, { payment: { listTransactions: async () => [] } });
  await runReconciliationCycle(world.reconciliation, randomUUID());
  expect(await stuckSwapFindings(transactionId)).toMatchObject([
    { kind: 'stuck_swap', status: 'open' },
  ]);
  expect((await ledgerOf(db, walletId)).find(({ id }) => id === transactionId)).toMatchObject({
    status: 'processing',
  });
  expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);

  await db.drizzle.db
    .update(walletTransaction)
    .set({ status: 'completed' })
    .where(eq(walletTransaction.id, transactionId));
  await runReconciliationCycle(world.reconciliation, randomUUID());
  expect(await stuckSwapFindings(transactionId)).toMatchObject([
    { kind: 'stuck_swap', status: 'resolved' },
  ]);
  expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);
});

it('keeps the ledger invariant clean when a matching manual credit resolves a stuck swap', async () => {
  const [{ userId, walletId, transactionId }, adminId] = await Promise.all([
    seedStuckSwap(),
    seedWalletAdmin(db, true),
  ]);
  const world = walletWorld(db, redis, { payment: { listTransactions: async () => [] } });
  await runReconciliationCycle(world.reconciliation, randomUUID());
  const [finding] = await stuckSwapFindings(transactionId);
  expect(finding).toMatchObject({ kind: 'stuck_swap', status: 'open', transactionId });

  const admin = world.client(adminId);
  const credit = await admin.manualAdjustment({
    userId,
    direction: 'credit',
    amount: '8',
    currency: 'USD',
    reason: 'Return funds after swap desk confirmed no fill',
    idempotencyKey: randomUUID(),
  });
  await admin.reconciliation.resolve({
    id: finding!.id,
    resolution: { outcome: 'credited', transactionId: credit.transactionId },
  });

  expect(await stuckSwapFindings(transactionId)).toMatchObject([
    { status: 'resolved', transactionId: credit.transactionId, resolvedBy: adminId },
  ]);
  expect(await auditFor(db, 'wallet.reconciliation_finding.resolved', finding!.id)).toMatchObject([
    {
      entry: {
        actorId: adminId,
        after: { status: 'resolved', outcome: 'credited', closedSwapId: transactionId },
      },
    },
  ]);
  const ledger = await ledgerOf(db, walletId);
  expect(ledger).toHaveLength(3);
  expect(ledger.find(({ id }) => id === transactionId)).toMatchObject({ status: 'failed' });
  expect(ledger.find(({ id }) => id === credit.transactionId)).toMatchObject({
    type: 'manual_credit',
    status: 'completed',
  });
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);

  const scanId = randomUUID();
  await expect(runLedgerInvariantCheck(world.reconciliation, scanId)).resolves.toEqual({
    runId: scanId,
  });
  expect(
    await db.drizzle.db.select().from(walletJobRun).where(eq(walletJobRun.runId, scanId)),
  ).toMatchObject([
    {
      status: 'completed',
      summary: {
        pairsChecked: expect.toSatisfy((count: number) => count > 0),
        balanceBreaches: 0,
        needsBaseline: 0,
      },
    },
  ]);
});
