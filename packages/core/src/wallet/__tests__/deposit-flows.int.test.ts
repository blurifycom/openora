import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  DEFAULT_PAYMENT_PROVIDER,
  type PaymentAdapter,
  type PaymentWebhookEvent,
} from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import {
  walletAsset,
  walletDepositAddress,
  walletDepositStatusEvent,
  walletReconciliationFinding,
  walletTransaction,
} from '../schema/index.js';
import { recordReconciliationFinding } from '../service/reconciliation-finding/record-reconciliation-finding.js';
import { reconcileDeposits } from '../service/reconciliation-checks/reconcile-deposits.js';
import { reportWaitingDeposits } from '../service/reconciliation-checks/report-waiting-deposits.js';
import { createCycleTally } from '../service/reconciliation/cycle-tally.js';
import { resolveFinding } from '../service/reconciliation/resolve-finding.js';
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

const deposit = (currency = 'USD', amount = '5') => ({
  kind: 'deposit' as const,
  address: randomUUID(),
  currency,
  amount,
  externalId: randomUUID(),
  txHash: randomUUID(),
});

const send = (event: PaymentWebhookEvent) =>
  walletWorld(db, redis, { webhook: event }).client().webhook({});
const pending = (event: ReturnType<typeof deposit>) => ({
  ...event,
  kind: 'deposit_status' as const,
  status: 'detected' as const,
});
const statuses = (externalId: string) =>
  db.drizzle.db
    .select()
    .from(walletDepositStatusEvent)
    .where(eq(walletDepositStatusEvent.externalId, externalId));
const findings = (externalId: string) =>
  db.drizzle.db
    .select()
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.externalId, externalId));
const addressFor = (userId: string, event: ReturnType<typeof deposit>, network?: string) =>
  db.drizzle.db.insert(walletDepositAddress).values({
    userId,
    address: event.address,
    currency: event.currency,
    network,
    providerName: DEFAULT_PAYMENT_PROVIDER,
  });

it.each([true, false])(
  'credits duplicate confirmations once with pending arriving first = %s',
  async (pendingFirst) => {
    const { userId, walletId } = await seedWallet(db);
    const event = deposit();
    await addressFor(userId, event);
    if (pendingFirst) {
      await send(pending(event));
      expect(await statuses(event.externalId)).toMatchObject([{ status: 'detected' }]);
      expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    }
    await Promise.all([send(event), send(event)]);
    await send(pending(event));
    const credits = (await ledgerOf(db, walletId)).filter(
      ({ providerRefId }) => providerRefId === event.externalId,
    );
    expect(credits).toMatchObject([{ type: 'deposit', status: 'completed' }]);
    expect(moneyCompare(await balanceOf(db, walletId), '15')).toBe(0);
    expect(await eventsFor(db, 'wallet.deposit.completed', credits[0]!.id)).toHaveLength(1);
    expect(await findings(event.externalId)).toEqual([]);
    expect(await statuses(event.externalId)).toHaveLength(Number(pendingFirst));
  },
);

it('files an unattributed deposit and keeps a below-floor deposit off the ledger', async () => {
  const { userId, walletId } = await seedWallet(db);
  const missing = deposit();
  const small = { ...deposit('BTC', '0.01'), network: randomUUID() };
  await Promise.all([
    addressFor(userId, small, small.network),
    db.drizzle.db.insert(walletAsset).values({
      currency: small.currency,
      network: small.network,
      providerAssetId: randomUUID(),
      minDeposit: '1',
      minWithdrawal: '1',
      withdrawalFee: '0',
    }),
  ]);
  await Promise.all([send(missing), send(small)]);
  expect(await findings(missing.externalId)).toMatchObject([{ kind: 'unattributed_deposit' }]);
  expect(await findings(small.externalId)).toMatchObject([{ kind: 'below_minimum_deposit' }]);
  expect(await statuses(small.externalId)).toMatchObject([{ status: 'below_minimum' }]);
  expect(await ledgerOf(db, walletId)).toHaveLength(1);
  expect(moneyCompare(await balanceOf(db, walletId, 'BTC'), '0')).toBe(0);
});

it('records a landed deposit for staff review when the operator hold policy applies', async () => {
  const { userId, walletId } = await seedWallet(db);
  const event = deposit();
  await addressFor(userId, event);
  const world = walletWorld(db, redis, {
    webhook: event,
    depositHold: {
      holdReason: async (_tx, candidate) =>
        candidate.userId === userId ? 'Operator deposit review' : null,
    },
  });
  const webhook = world.client().webhook;
  await Promise.all([webhook({}), webhook({})]);
  expect(
    (await ledgerOf(db, walletId)).filter(
      ({ providerRefId }) => providerRefId === event.externalId,
    ),
  ).toMatchObject([
    { status: 'on_hold', balanceAfter: null, reviewReason: 'Operator deposit review' },
  ]);
  expect(await findings(event.externalId)).toMatchObject([{ kind: 'held_deposit' }]);
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
});

it('reports a deposit currency mismatch without crediting the address owner', async () => {
  const { userId, walletId } = await seedWallet(db);
  const event = deposit();
  await addressFor(userId, event);
  await send({ ...event, currency: 'EUR' });
  expect(await findings(event.externalId)).toMatchObject([{ kind: 'currency_mismatch' }]);
  expect(await ledgerOf(db, walletId)).toHaveLength(1);
  expect(moneyCompare(await balanceOf(db, walletId, 'EUR'), '0')).toBe(0);
});

it('reports a charge whose ledger row stopped waiting, and credits only its owner', async () => {
  const [{ userId, walletId }, stranger, adminId] = await Promise.all([
    seedWallet(db),
    seedWallet(db),
    seedWalletAdmin(db, true),
  ]);
  const externalId = randomUUID();
  const world = walletWorld(db, redis, {
    payment: {
      processDeposit: async () => {
        await db.drizzle.db
          .update(walletTransaction)
          .set({ status: 'failed' })
          .where(
            and(eq(walletTransaction.walletId, walletId), eq(walletTransaction.status, 'pending')),
          );
        return { status: 'completed', externalId };
      },
    },
  });
  const request = { amount: '5', currency: 'USD', idempotencyKey: randomUUID() };

  const answered = await world.client(userId).deposit(request);

  expect(answered.status).toBe('failed');
  expect(await world.client(userId).deposit(request)).toEqual(answered);
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
  expect(await eventsFor(db, 'wallet.deposit.completed', answered.transactionId)).toHaveLength(0);
  const filed = await findings(externalId);
  expect(filed).toMatchObject([
    {
      kind: 'missing_deposit',
      providerName: DEFAULT_PAYMENT_PROVIDER,
      currency: 'USD',
      transactionId: answered.transactionId,
    },
  ]);
  expect(moneyCompare(filed[0]!.amount!, '5')).toBe(0);
  expect(filed[0]!.detail).toContain(answered.transactionId);
  expect(await auditFor(db, 'wallet.reconciliation_finding.recorded', filed[0]!.id)).toHaveLength(
    1,
  );

  const credit = (named?: string) =>
    resolveFinding(world.reconciliation, {
      adminId,
      id: filed[0]!.id,
      resolution: { outcome: 'credited', userId: named },
    });
  await expect(credit(stranger.userId)).rejects.toMatchObject({
    name: 'ReconciliationAttributionError',
  });
  expect(moneyCompare(await balanceOf(db, stranger.walletId), '10')).toBe(0);
  await credit();
  expect(moneyCompare(await balanceOf(db, walletId), '15')).toBe(0);
});

const answering = (
  status: Awaited<ReturnType<PaymentAdapter['processDeposit']>>['status'],
  externalId: string,
) => ({ payment: { processDeposit: async () => ({ status, externalId }) } });

const request = () => ({ amount: '5', currency: 'USD', idempotencyKey: randomUUID() });

const rowOf = async (walletId: string, transactionId: string) =>
  (await ledgerOf(db, walletId)).find(({ id }) => id === transactionId);

const landing = (externalId: string, amount = '5', currency = 'USD') => ({
  ...deposit(currency, amount),
  externalId,
});

async function waitingDeposit() {
  const externalId = randomUUID();
  const [player, adminId] = await Promise.all([seedWallet(db), seedWalletAdmin(db, true)]);
  const world = walletWorld(db, redis, answering('pending', externalId));
  const body = request();
  const { transactionId, status } = await world.client(player.userId).deposit(body);
  expect(status).toBe('pending');
  return { ...player, adminId, externalId, world, body, transactionId };
}

const report = (world: ReturnType<typeof walletWorld>) =>
  reportWaitingDeposits(world.reconciliation, {
    runId: randomUUID(),
    waitingAfterMinutes: 0,
    batchSize: 1_000,
    tally: createCycleTally(),
  });

it('credits a deposit the provider left pending only when its webhook confirms it', async () => {
  const { walletId, userId, externalId, world, body, transactionId } = await waitingDeposit();
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
  expect(await eventsFor(db, 'wallet.deposit.completed', transactionId)).toHaveLength(0);
  await report(world);
  expect(await findings(externalId)).toMatchObject([
    { kind: 'missing_deposit', status: 'open', transactionId },
  ]);

  const event = landing(externalId);
  await Promise.all([send(event), send(event)]);

  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'completed' });
  expect(await ledgerOf(db, walletId)).toHaveLength(2);
  expect(moneyCompare(await balanceOf(db, walletId), '15')).toBe(0);
  expect(await eventsFor(db, 'wallet.deposit.completed', transactionId)).toHaveLength(1);
  expect(await findings(externalId)).toMatchObject([{ status: 'resolved', resolvedBy: null }]);
  expect(await world.client(userId).deposit(body)).toEqual({ transactionId, status: 'completed' });
});

it('does not credit a deposit the provider refused, and reports it when the money lands', async () => {
  const { userId, playerId, walletId } = await seedWallet(db);
  const externalId = randomUUID();
  const world = walletWorld(db, redis, answering('failed', externalId));
  const answered = await world.client(userId).deposit(request());
  expect(answered.status).toBe('failed');
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
  expect(await findings(externalId)).toEqual([]);
  expect(await auditFor(db, 'wallet.deposit.failed', playerId)).toMatchObject([
    { entry: { after: { externalId, transactionId: answered.transactionId } } },
  ]);

  await send(landing(externalId));
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
  const [filed] = await findings(externalId);
  expect(filed).toMatchObject({
    kind: 'missing_deposit',
    transactionId: answered.transactionId,
  });
  const adminId = await seedWalletAdmin(db, true);
  await resolveFinding(world.reconciliation, {
    adminId,
    id: filed!.id,
    resolution: { outcome: 'credited' },
  });
  expect(moneyCompare(await balanceOf(db, walletId), '15')).toBe(0);
});

it('fails a waiting deposit when the provider reports it failed', async () => {
  const { walletId, externalId, transactionId } = await waitingDeposit();
  const { txHash: _txHash, ...event } = landing(externalId);
  await send({ ...event, kind: 'deposit_status', status: 'detected' });
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'pending' });
  await send({ ...event, kind: 'deposit_status', status: 'failed' });
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'failed' });
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
});

it('lets staff credit a waiting deposit once, on the row the player holds', async () => {
  const { walletId, adminId, externalId, world, transactionId } = await waitingDeposit();
  await report(world);
  const [filed] = await findings(externalId);
  const credit = () =>
    resolveFinding(world.reconciliation, {
      adminId,
      id: filed!.id,
      resolution: { outcome: 'credited' },
    });
  await Promise.all(
    [credit(), credit(), send(landing(externalId))].map((p) => p.catch(() => null)),
  );
  await send(landing(externalId));
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'completed' });
  expect(await ledgerOf(db, walletId)).toHaveLength(2);
  expect(moneyCompare(await balanceOf(db, walletId), '15')).toBe(0);
  expect(await eventsFor(db, 'wallet.deposit.completed', transactionId)).toHaveLength(1);
});

it('never credits a waiting deposit staff refunded', async () => {
  const { walletId, adminId, externalId, world, transactionId } = await waitingDeposit();
  await report(world);
  const [filed] = await findings(externalId);
  await resolveFinding(world.reconciliation, {
    adminId,
    id: filed!.id,
    resolution: {
      outcome: 'refunded',
      amount: '5',
      txHash: randomUUID(),
      destinationAddress: randomUUID(),
    },
  });
  await send(landing(externalId));
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'refunded' });
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
});

it.each([
  { landed: '7', currency: 'USD', kind: 'amount_mismatch' },
  { landed: '5', currency: 'EUR', kind: 'currency_mismatch' },
])('reports a waiting deposit that lands as $landed $currency', async (reported) => {
  const { walletId, externalId, transactionId } = await waitingDeposit();
  await send(landing(externalId, reported.landed, reported.currency));
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'pending' });
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
  expect(await findings(externalId)).toMatchObject([{ kind: reported.kind, transactionId }]);
});

it('credits the amount that landed when staff settle an amount mismatch', async () => {
  const { walletId, adminId, externalId, world, transactionId } = await waitingDeposit();
  await send(landing(externalId, '7'));
  const [filed] = await findings(externalId);
  await resolveFinding(world.reconciliation, {
    adminId,
    id: filed!.id,
    resolution: { outcome: 'credited' },
  });
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'failed' });
  expect(moneyCompare(await balanceOf(db, walletId), '17')).toBe(0);
  await send(landing(externalId, '7'));
  expect(moneyCompare(await balanceOf(db, walletId), '17')).toBe(0);
});

it('holds a confirmed deposit when the operator hold policy applies', async () => {
  const { walletId, externalId, transactionId } = await waitingDeposit();
  await walletWorld(db, redis, {
    webhook: landing(externalId),
    depositHold: { holdReason: async () => 'Operator deposit review' },
  })
    .client()
    .webhook({});
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'on_hold' });
  expect(await findings(externalId)).toMatchObject([{ kind: 'held_deposit', transactionId }]);
  expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
});

it('names the ledger row on a finding the cycle filed first, so only its owner is credited', async () => {
  const [player, stranger, adminId] = await Promise.all([
    seedWallet(db),
    seedWallet(db),
    seedWalletAdmin(db, true),
  ]);
  const externalId = randomUUID();
  const world = walletWorld(db, redis, {
    payment: {
      processDeposit: async () => {
        await recordReconciliationFinding(
          db.drizzle.db,
          {
            runId: randomUUID(),
            providerName: DEFAULT_PAYMENT_PROVIDER,
            kind: 'unattributed_deposit',
            amount: '5',
            currency: 'USD',
            externalId,
          },
          world.service.audit,
        );
        return { status: 'pending', externalId };
      },
    },
  });
  const { transactionId } = await world.client(player.userId).deposit(request());
  const [filed] = await findings(externalId);
  expect(filed).toMatchObject({ kind: 'unattributed_deposit', transactionId });
  expect(await auditFor(db, 'wallet.reconciliation_finding.filled', filed!.id)).toHaveLength(1);
  const credit = (userId?: string) =>
    resolveFinding(world.reconciliation, {
      adminId,
      id: filed!.id,
      resolution: { outcome: 'credited', userId },
    });
  await expect(credit(stranger.userId)).rejects.toMatchObject({
    name: 'ReconciliationAttributionError',
  });
  await credit();
  expect(moneyCompare(await balanceOf(db, player.walletId), '15')).toBe(0);
  expect(moneyCompare(await balanceOf(db, stranger.walletId), '10')).toBe(0);
});

it('closes the finding a cycle filed for a deposit that then completed', async () => {
  const { userId, walletId } = await seedWallet(db);
  const externalId = randomUUID();
  const world = walletWorld(db, redis, {
    payment: {
      processDeposit: async () => {
        await send(landing(externalId));
        return { status: 'completed', externalId };
      },
    },
  });
  await world.client(userId).deposit(request());
  expect(moneyCompare(await balanceOf(db, walletId), '15')).toBe(0);
  expect(await findings(externalId)).toMatchObject([{ status: 'resolved' }]);
});

it('keeps the difference for staff when the charge settles less than was reported first', async () => {
  const [{ userId, walletId }, adminId] = await Promise.all([
    seedWallet(db),
    seedWalletAdmin(db, true),
  ]);
  const externalId = randomUUID();
  const world = walletWorld(db, redis, {
    payment: {
      processDeposit: async () => {
        await send(landing(externalId, '8'));
        return { status: 'completed', externalId };
      },
    },
  });
  const { transactionId } = await world.client(userId).deposit(request());
  expect(moneyCompare(await balanceOf(db, walletId), '15')).toBe(0);
  const open = (await findings(externalId)).filter(({ status }) => status === 'open');
  expect(open).toMatchObject([{ kind: 'amount_mismatch', transactionId }]);
  expect(moneyCompare(open[0]!.amount!, '8')).toBe(0);

  await resolveFinding(world.reconciliation, {
    adminId,
    id: open[0]!.id,
    resolution: { outcome: 'credited' },
  });
  expect(moneyCompare(await balanceOf(db, walletId), '18')).toBe(0);
});

it('does not report a deposit that was credited while the check was running', async () => {
  const first = await waitingDeposit();
  const second = await waitingDeposit();
  const { audit } = first.world.reconciliation;
  const creditSecondAfterFirst = async (entry: { after?: unknown }) => {
    if (JSON.stringify(entry.after).includes(first.externalId)) {
      await send(landing(second.externalId));
    }
  };
  await reportWaitingDeposits(
    {
      ...first.world.reconciliation,
      audit: {
        ...audit,
        record: async (entry) => {
          await creditSecondAfterFirst(entry);
          return audit.record(entry);
        },
        recordInTransaction: async (txn, entry) => {
          await creditSecondAfterFirst(entry);
          return audit.recordInTransaction(txn, entry);
        },
      },
    },
    { runId: randomUUID(), waitingAfterMinutes: 0, batchSize: 1_000, tally: createCycleTally() },
  );
  expect(moneyCompare(await balanceOf(db, second.walletId), '15')).toBe(0);
  expect(await findings(first.externalId)).toMatchObject([{ status: 'open' }]);
  expect(await findings(second.externalId)).toEqual([]);
});

it('does not report a polled deposit that was credited after the ledger was read', async () => {
  const { walletId, externalId, world, transactionId } = await waitingDeposit();
  const stale = await rowOf(walletId, transactionId);
  await send(landing(externalId));

  await reconcileDeposits(world.reconciliation, {
    runId: randomUUID(),
    providerName: DEFAULT_PAYMENT_PROVIDER,
    deposits: [landing(externalId)],
    ledger: new Map([[externalId, stale!]]),
    seen: new Map(),
    tally: createCycleTally(),
  });

  expect(await findings(externalId)).toEqual([]);
});

it('reports a polled deposit whose ledger row failed after the ledger was read', async () => {
  const { walletId, externalId, world, transactionId } = await waitingDeposit();
  const stale = await rowOf(walletId, transactionId);
  await send({ ...landing(externalId), kind: 'deposit_status', status: 'failed' });
  expect(await rowOf(walletId, transactionId)).toMatchObject({ status: 'failed' });

  await reconcileDeposits(world.reconciliation, {
    runId: randomUUID(),
    providerName: DEFAULT_PAYMENT_PROVIDER,
    deposits: [landing(externalId)],
    ledger: new Map([[externalId, stale!]]),
    seen: new Map(),
    tally: createCycleTally(),
  });

  expect(await findings(externalId)).toMatchObject([
    { kind: 'missing_deposit', status: 'open', transactionId },
  ]);
});
