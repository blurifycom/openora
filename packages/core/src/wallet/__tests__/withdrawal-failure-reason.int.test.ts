import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PaymentRejectedError } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import { walletAutoWithdrawalConfig } from '../schema/index.js';
import {
  auditFor,
  balanceOf,
  eventsFor,
  ledgerOf,
  seedWallet,
  seedWalletAdmin,
  walletWorld,
} from '../../testing/wallet-flow-harness.js';

const logLines: string[] = [];

vi.mock('pino', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pino')>();
  const capture = { write: (line: string) => void logLines.push(line) };
  return {
    ...actual,
    pino: Object.assign(
      (options: Parameters<typeof actual.pino>[0]) => actual.pino(options, capture),
      actual.pino,
    ),
  };
});

let db: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  db = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([db?.drop(), redis?.quit()]);
});

const request = (amount = '8') => ({ amount, currency: 'USD', idempotencyKey: randomUUID() });

const logsFor = (transactionId: string) =>
  logLines
    .map((line): Record<string, unknown> => JSON.parse(line))
    .filter((entry) => entry['transactionId'] === transactionId);

const vaultMessage = 'Vault 3 holds 0.0011 LTC, needs 0.25 LTC';

describe('withdrawal failure reason', () => {
  it('records the reason of a refused payout, logs it and refunds once', async () => {
    const [{ userId, playerId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const world = walletWorld(db, redis, {
      payment: {
        processWithdrawal: async () => {
          throw new PaymentRejectedError('payout refused', {
            reason: { code: 'INSUFFICIENT_FUNDS', message: vaultMessage },
            vendorStatus: 'FAILED',
          });
        },
      },
    });
    const { transactionId } = await world.client(userId).withdraw(request());
    const approve = () =>
      world.client(adminId).withdrawals.approve({ withdrawalId: transactionId });

    await expect(approve()).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(approve()).rejects.toMatchObject({ code: 'CONFLICT' });

    expect((await ledgerOf(db, walletId)).find(({ id }) => id === transactionId)).toMatchObject({
      status: 'failed',
    });
    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    const reason = { code: 'INSUFFICIENT_FUNDS', message: vaultMessage };
    expect(await eventsFor(db, 'wallet.withdrawal.failed', transactionId)).toMatchObject([
      { payload: { transactionId, reason } },
    ]);
    expect(await auditFor(db, 'wallet.withdrawal.failed', playerId)).toMatchObject([
      { entry: { after: { transactionId, reason, vendorStatus: 'FAILED' } } },
    ]);
    const warned = logsFor(transactionId).filter(({ level }) => level === 40);
    expect(warned).toMatchObject([{ reasonCode: 'INSUFFICIENT_FUNDS', vendorStatus: 'FAILED' }]);
    expect(JSON.stringify(warned)).not.toContain('Vault 3');
  });

  it('records the reason and vendor status a failed webhook carries, once', async () => {
    const [{ userId, playerId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const externalId = randomUUID();
    const world = walletWorld(db, redis, {
      payment: { processWithdrawal: async () => ({ externalId, status: 'processing' }) },
    });
    const { transactionId } = await world.client(userId).withdraw(request());
    await expect(
      world.client(adminId).withdrawals.approve({ withdrawalId: transactionId }),
    ).resolves.toEqual({ transactionId, status: 'processing' });

    const failed = {
      kind: 'withdrawal',
      externalId,
      status: 'failed',
      vendorStatus: 'BLOCKED',
      reason: { code: 'ADDRESS_NOT_WHITELISTED' },
    } as const;
    await Promise.all([
      world.service.reconcileWithdrawalStatus(failed),
      world.service.reconcileWithdrawalStatus(failed),
    ]);

    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    const reason = { code: 'ADDRESS_NOT_WHITELISTED', message: null };
    expect(await eventsFor(db, 'wallet.withdrawal.failed', transactionId)).toMatchObject([
      { payload: { reason } },
    ]);
    expect(await auditFor(db, 'wallet.withdrawal.failed', playerId)).toMatchObject([
      { entry: { after: { reason, vendorStatus: 'BLOCKED' } } },
    ]);
    expect(logsFor(transactionId).filter(({ level }) => level === 40)).toMatchObject([
      { reasonCode: 'ADDRESS_NOT_WHITELISTED', vendorStatus: 'BLOCKED' },
    ]);
  });

  it('logs why the provider refused an auto-approved payout', async () => {
    const { userId, playerId, walletId } = await seedWallet(db);
    await db.drizzle.db
      .insert(walletAutoWithdrawalConfig)
      .values({ fiatThreshold: '20', cryptoThreshold: '20' })
      .onConflictDoUpdate({
        target: walletAutoWithdrawalConfig.singletonKey,
        set: { fiatThreshold: '20', cryptoThreshold: '20' },
      });
    const world = walletWorld(db, redis, {
      autoWithdrawal: true,
      payment: {
        processWithdrawal: async () => {
          throw new PaymentRejectedError('payout refused', {
            reason: { code: 'TRAVEL_RULE_REJECTED' },
            vendorStatus: 'REJECTED',
          });
        },
      },
    });
    const { transactionId } = await world.client(userId).withdraw(request());

    await world.service.autoApproveScreenedWithdrawal({
      userId,
      transactionId,
      reviewRequired: false,
      screenerReviewRequired: false,
    });

    expect((await ledgerOf(db, walletId)).find(({ id }) => id === transactionId)).toMatchObject({
      status: 'failed',
    });
    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    expect(await auditFor(db, 'wallet.withdrawal.failed', playerId)).toMatchObject([
      { entry: { after: { reason: { code: 'TRAVEL_RULE_REJECTED' }, vendorStatus: 'REJECTED' } } },
    ]);
    expect(
      logsFor(transactionId)
        .filter(({ level }) => level === 40)
        .map(({ msg, reasonCode, vendorStatus }) => ({ msg, reasonCode, vendorStatus })),
    ).toEqual(
      expect.arrayContaining([
        {
          msg: 'auto-withdrawal refused by the payment provider',
          reasonCode: 'TRAVEL_RULE_REJECTED',
          vendorStatus: 'REJECTED',
        },
      ]),
    );
  });
});
