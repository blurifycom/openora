import { reconcileWithdrawalStatus } from '../service/withdrawal-approval/reconcile-withdrawal-status.js';
import { autoApproveScreenedWithdrawal } from '../service/auto-approval/auto-approve-screened-withdrawal.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PaymentRejectedError } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import { walletAutoWithdrawalConfig } from '../schema/index.js';
import { capturedLogs } from '../../testing/log-capture.js';
import {
  auditFor,
  balanceOf,
  eventsFor,
  ledgerOf,
  seedWallet,
  seedWalletAdmin,
  walletWorld,
} from '../../testing/wallet-flow-harness.js';

vi.mock('pino', async (importOriginal) =>
  (await import('../../testing/log-capture.js')).capturingPino(await importOriginal()),
);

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

const warningsFor = (transactionId: string) =>
  capturedLogs().filter(
    (entry) => entry['transactionId'] === transactionId && entry['level'] === 40,
  );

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
    const warned = warningsFor(transactionId);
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
      reconcileWithdrawalStatus(world.service, failed),
      reconcileWithdrawalStatus(world.service, failed),
    ]);

    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    const reason = { code: 'ADDRESS_NOT_WHITELISTED', message: null };
    expect(await eventsFor(db, 'wallet.withdrawal.failed', transactionId)).toMatchObject([
      { payload: { reason } },
    ]);
    expect(await auditFor(db, 'wallet.withdrawal.failed', playerId)).toMatchObject([
      { entry: { after: { reason, vendorStatus: 'BLOCKED' } } },
    ]);
    expect(warningsFor(transactionId)).toMatchObject([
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

    await autoApproveScreenedWithdrawal(world.service, {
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
    expect(warningsFor(transactionId)).toMatchObject([
      { reasonCode: 'TRAVEL_RULE_REJECTED', vendorStatus: 'REJECTED' },
    ]);
  });

  it('records the reason of a payout the provider returns as failed', async () => {
    const [{ userId, playerId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const world = walletWorld(db, redis, {
      payment: {
        processWithdrawal: async () => ({
          externalId: randomUUID(),
          status: 'failed',
          reason: { code: 'DESTINATION_REJECTED' },
          vendorStatus: 'REJECTED',
        }),
      },
    });
    const { transactionId } = await world.client(userId).withdraw(request());

    await expect(
      world.client(adminId).withdrawals.approve({ withdrawalId: transactionId }),
    ).resolves.toEqual({ transactionId, status: 'failed' });

    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    const reason = { code: 'DESTINATION_REJECTED', message: null };
    expect(await eventsFor(db, 'wallet.withdrawal.failed', transactionId)).toMatchObject([
      { payload: { reason } },
    ]);
    expect(await auditFor(db, 'wallet.withdrawal.failed', playerId)).toMatchObject([
      { entry: { after: { reason, vendorStatus: 'REJECTED' } } },
    ]);
  });

  it('refunds a refused payout whose reason Postgres or the event schema would reject', async () => {
    const [{ userId, playerId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const splitEmoji = `${'a'.repeat(499)}\u{1F4B8}`;
    const world = walletWorld(db, redis, {
      payment: {
        processWithdrawal: async () => {
          throw new PaymentRejectedError('payout refused', {
            reason: JSON.parse('{"code":1427,"message":["not","text"]}'),
            vendorStatus: `FAIL\u0000ED`,
          });
        },
      },
    });
    const vendorText = walletWorld(db, redis, {
      payment: {
        processWithdrawal: async () => {
          throw new PaymentRejectedError('payout refused', {
            reason: { code: 'NO\u0000FUNDS', message: splitEmoji },
          });
        },
      },
    });
    const noFailure = walletWorld(db, redis, {
      payment: {
        processWithdrawal: async () => {
          throw new PaymentRejectedError('payout refused', JSON.parse('null'));
        },
      },
    });
    const first = await world.client(userId).withdraw(request('3'));
    const third = await world.client(userId).withdraw(request('3'));
    const second = await world.client(userId).withdraw(request('3'));

    await expect(
      world.client(adminId).withdrawals.approve({ withdrawalId: first.transactionId }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      vendorText.client(adminId).withdrawals.approve({ withdrawalId: second.transactionId }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      noFailure.client(adminId).withdrawals.approve({ withdrawalId: third.transactionId }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    expect(await auditFor(db, 'wallet.withdrawal.failed', playerId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entry: expect.objectContaining({
            after: expect.objectContaining({
              transactionId: first.transactionId,
              reason: { code: '1427', message: null },
              vendorStatus: 'FAILED',
            }),
          }),
        }),
        expect.objectContaining({
          entry: expect.objectContaining({
            after: expect.objectContaining({
              transactionId: second.transactionId,
              reason: { code: 'NOFUNDS', message: 'a'.repeat(499) },
            }),
          }),
        }),
      ]),
    );
  });
});
