import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LimitPeriod, User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { LimitThresholdDetailSchema } from '../../contract/index.js';
import { migrate } from '../../migrate.js';
import { rgFlag, userLimit } from '../../schema/index.js';
import { RgMonitoringService } from '../rg-monitoring.service.js';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
});

afterEach(async () => {
  await db.drop();
});

type DepositLimit = { amount: string; currency: string; period: LimitPeriod };

function monitorWithSpend(spend: Record<string, string>) {
  return new RgMonitoringService({
    drizzle: db.drizzle,
    ledger: {
      spendFor: async (_db, _userId, _type, period, _from, currency) =>
        spend[`${period}:${currency}`] ?? '0',
    },
  });
}

async function withDepositLimits(limits: readonly DepositLimit[]) {
  const userId = randomUUID();
  for (const limit of limits) {
    await db.drizzle.db.insert(userLimit).values({ userId, type: 'deposit', ...limit });
  }
  return userId;
}

async function activeFlagsOf(userId: User['id']) {
  const rows = await db.drizzle.db.select().from(rgFlag).where(eq(rgFlag.userId, userId));
  return rows.filter((r) => r.status === 'active');
}

const DAILY_NEAR: DepositLimit = { amount: '100.00', currency: 'EUR', period: 'daily' };
const WEEKLY_FAR: DepositLimit = { amount: '1000.00', currency: 'EUR', period: 'weekly' };
const SPEND = { 'daily:EUR': '90.00', 'weekly:EUR': '90.00' };

describe('limit threshold flag with several limits of one type', () => {
  it.each([
    ['daily first', [DAILY_NEAR, WEEKLY_FAR]],
    ['weekly first', [WEEKLY_FAR, DAILY_NEAR]],
  ] as const)(
    'keeps the flag a daily limit at threshold raised when a weekly one is far below (%s)',
    async (_order, limits) => {
      const userId = await withDepositLimits(limits);

      await monitorWithSpend(SPEND).evaluateUser(userId, 'wallet.deposit.completed');

      const flags = await activeFlagsOf(userId);
      expect(flags).toHaveLength(1);
      expect(flags[0]?.limitType).toBe('deposit');
      const detail = LimitThresholdDetailSchema.parse(flags[0]?.detail);
      expect(detail).toMatchObject({
        actual: '90.00',
        period: 'daily',
        currency: 'EUR',
      });
      expect(detail.pct).toBeCloseTo(90);
    },
  );

  it('keeps the flag when one currency is at threshold and another of the same period is not', async () => {
    const userId = await withDepositLimits([
      { amount: '100.00', currency: 'EUR', period: 'daily' },
      { amount: '100.00', currency: 'USD', period: 'daily' },
    ]);

    await monitorWithSpend({ 'daily:EUR': '95.00', 'daily:USD': '5.00' }).evaluateUser(
      userId,
      'wallet.deposit.completed',
    );

    const flags = await activeFlagsOf(userId);
    expect(flags).toHaveLength(1);
    expect(LimitThresholdDetailSchema.parse(flags[0]?.detail).currency).toBe('EUR');
  });

  it('reports the limit closest to its cap when several are at threshold', async () => {
    const userId = await withDepositLimits([
      DAILY_NEAR,
      { amount: '100.00', currency: 'EUR', period: 'weekly' },
    ]);

    await monitorWithSpend({ 'daily:EUR': '85.00', 'weekly:EUR': '99.00' }).evaluateUser(
      userId,
      'wallet.deposit.completed',
    );

    const flags = await activeFlagsOf(userId);
    expect(flags).toHaveLength(1);
    expect(LimitThresholdDetailSchema.parse(flags[0]?.detail)).toMatchObject({
      period: 'weekly',
      actual: '99.00',
    });
  });

  it('clears the flag once every limit of the type is below threshold', async () => {
    const userId = await withDepositLimits([DAILY_NEAR, WEEKLY_FAR]);
    await monitorWithSpend(SPEND).evaluateUser(userId, 'wallet.deposit.completed');

    await monitorWithSpend({ 'daily:EUR': '10.00', 'weekly:EUR': '10.00' }).evaluateUser(
      userId,
      'wallet.deposit.completed',
    );

    expect(await activeFlagsOf(userId)).toHaveLength(0);
  });

  it('keeps the flag when the only other limit of the type cannot be evaluated', async () => {
    const userId = await withDepositLimits([DAILY_NEAR, WEEKLY_FAR]);
    await monitorWithSpend(SPEND).evaluateUser(userId, 'wallet.deposit.completed');
    await db.drizzle.db
      .update(userLimit)
      .set({ currency: null })
      .where(eq(userLimit.period, 'daily'));

    await monitorWithSpend({ 'weekly:EUR': '10.00' }).evaluateUser(
      userId,
      'wallet.deposit.completed',
    );

    expect(await activeFlagsOf(userId)).toHaveLength(1);
  });
});
