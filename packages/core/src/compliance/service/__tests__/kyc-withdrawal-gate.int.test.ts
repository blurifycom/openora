import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { seedCompletedDeposit } from '../../../testing/seed-wallet.js';
import { WalletReaderService } from '@openora/core/wallet/seed';
import { createKycWithdrawalGate } from '../../adapters/create-kyc-withdrawal-gate.js';
import { globalKycConfig } from '../../schema/index.js';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await createTestDb();
}, 120_000);

afterAll(() => testDb?.drop());

function gate() {
  const reader = new WalletReaderService({ drizzle: testDb.drizzle, pivotCurrency: 'USD' });
  return createKycWithdrawalGate({
    drizzle: testDb.drizzle,
    rates: undefined,
    walletReader: reader,
  });
}

describe('withdrawal policy evaluation', () => {
  it('requires KYC when the pivot amount is unknown', async () => {
    const userId = randomUUID();
    await seedCompletedDeposit(testDb, userId, '1');

    const required = await gate().requiresKycForWithdrawal({
      userId,
      pivotAmount: null,
      pivotCurrency: 'USD',
    });

    expect(required).toBe(true);
  });

  it('uses the default threshold when no configuration row exists', async () => {
    const atThreshold = randomUUID();
    const aboveThreshold = randomUUID();
    await seedCompletedDeposit(testDb, atThreshold, '10000');
    await seedCompletedDeposit(testDb, aboveThreshold, '10000.01');
    const policy = gate();

    expect(
      await policy.requiresKycForWithdrawal({
        userId: atThreshold,
        pivotAmount: '5000000',
        pivotCurrency: 'USD',
      }),
    ).toBe(false);
    expect(
      await policy.requiresKycForWithdrawal({
        userId: aboveThreshold,
        pivotAmount: '5000000',
        pivotCurrency: 'USD',
      }),
    ).toBe(true);
  });

  it('compares a single withdrawal strictly above the configured threshold', async () => {
    const isolatedDb = await createTestDb();
    try {
      const userId = randomUUID();
      await isolatedDb.drizzle.db.insert(globalKycConfig).values({ withdrawalThreshold: '200' });
      const reader = new WalletReaderService({ drizzle: isolatedDb.drizzle, pivotCurrency: 'USD' });
      const policy = createKycWithdrawalGate({
        drizzle: isolatedDb.drizzle,
        rates: undefined,
        walletReader: reader,
      });

      await expect(
        policy.requiresKycForWithdrawal({ userId, pivotAmount: '200', pivotCurrency: 'USD' }),
      ).resolves.toBe(false);
      await expect(
        policy.requiresKycForWithdrawal({ userId, pivotAmount: '200.01', pivotCurrency: 'USD' }),
      ).resolves.toBe(true);
    } finally {
      await isolatedDb.drop();
    }
  });
});
