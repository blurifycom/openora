import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER, type PaymentWebhookEvent } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import {
  walletAsset,
  walletDepositAddress,
  walletDepositStatusEvent,
  walletReconciliationFinding,
  walletTransaction,
} from '../schema/index.js';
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
