import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LimitPeriod, User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, makeRgSpendLedger, type TestDb } from '@openora/core/testing';
import { LimitThresholdDetailSchema } from '../../contract/index.js';
import { migrate } from '../../migrate.js';
import { rgFlag, userLimit } from '../../schema/index.js';
import { createRgMonitorDeps } from '../rg-monitoring/deps.js';
import { evaluateUser } from '../rg-monitoring/evaluate-user.js';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
});

afterEach(async () => {
  await db.drop();
});

function monitorWithSpend(spendByPeriodCurrency: Record<string, string>) {
  return createRgMonitorDeps({
    drizzle: db.drizzle,
    ledger: makeRgSpendLedger(spendByPeriodCurrency),
  });
}

async function flagsOf(userId: User['id']) {
  return db.drizzle.db.select().from(rgFlag).where(eq(rgFlag.userId, userId));
}

describe('limit threshold flag detail', () => {
  it('records the currency of the limit that raised the flag', async () => {
    const userId = randomUUID();
    await db.drizzle.db.insert(userLimit).values({
      userId,
      type: 'loss',
      amount: '10.00',
      currency: 'USD',
      period: 'daily',
    });

    await evaluateUser(monitorWithSpend({ 'daily:USD': '20.70' }), userId, 'gaming.round.ended');

    const [flag] = await flagsOf(userId);
    expect(flag?.flagType).toBe('limit_threshold');
    expect(flag?.limitType).toBe('loss');
    const detail = LimitThresholdDetailSchema.parse(flag?.detail);
    expect(detail).toMatchObject({
      actual: '20.70',
      period: 'daily',
      currency: 'USD',
    });
    expect(detail.pct).toBeCloseTo(207);
  });

  it('writes the currency onto an active flag raised before it was recorded', async () => {
    const userId = randomUUID();
    await db.drizzle.db.insert(userLimit).values({
      userId,
      type: 'deposit',
      amount: '50.00',
      currency: 'EUR',
      period: 'weekly',
    });
    await db.drizzle.db.insert(rgFlag).values({
      userId,
      flagType: 'limit_threshold',
      limitType: 'deposit',
      detail: { actual: '40.00', limit: '50.00', period: 'weekly', pct: 80 },
    });

    await evaluateUser(
      monitorWithSpend({ 'weekly:EUR': '45.00' }),
      userId,
      'wallet.deposit.completed',
    );

    const flags = await flagsOf(userId);
    expect(flags).toHaveLength(1);
    expect(LimitThresholdDetailSchema.parse(flags[0]?.detail).currency).toBe('EUR');
  });

  it('still parses a stored flag detail that has no currency', () => {
    expect(
      LimitThresholdDetailSchema.parse({
        actual: '8.00',
        limit: '10.00',
        period: 'daily',
        pct: 80,
      }),
    ).toEqual({ actual: '8.00', limit: '10.00', period: 'daily', pct: 80 });
  });
});

type DepositLimit = { amount: string; currency: string; period: LimitPeriod };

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

      await evaluateUser(monitorWithSpend(SPEND), userId, 'wallet.deposit.completed');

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

    await evaluateUser(
      monitorWithSpend({ 'daily:EUR': '95.00', 'daily:USD': '5.00' }),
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

    await evaluateUser(
      monitorWithSpend({ 'daily:EUR': '85.00', 'weekly:EUR': '99.00' }),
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
    await evaluateUser(monitorWithSpend(SPEND), userId, 'wallet.deposit.completed');

    await evaluateUser(
      monitorWithSpend({ 'daily:EUR': '10.00', 'weekly:EUR': '10.00' }),
      userId,
      'wallet.deposit.completed',
    );

    expect(await activeFlagsOf(userId)).toHaveLength(0);
  });

  it('clears a flag whose limit type has no limits left', async () => {
    const userId = await withDepositLimits([DAILY_NEAR]);
    await evaluateUser(monitorWithSpend(SPEND), userId, 'wallet.deposit.completed');
    await db.drizzle.db.delete(userLimit).where(eq(userLimit.userId, userId));

    await evaluateUser(monitorWithSpend(SPEND), userId, 'rg.limit.set');

    expect(await activeFlagsOf(userId)).toHaveLength(0);
  });

  it('keeps the flag when the only limit left at threshold cannot be evaluated', async () => {
    const userId = await withDepositLimits([DAILY_NEAR, WEEKLY_FAR]);
    await evaluateUser(monitorWithSpend(SPEND), userId, 'wallet.deposit.completed');
    await db.drizzle.db.delete(userLimit).where(eq(userLimit.period, 'weekly'));
    await db.drizzle.db
      .update(userLimit)
      .set({ currency: null })
      .where(eq(userLimit.period, 'daily'));

    await evaluateUser(monitorWithSpend(SPEND), userId, 'rg.limit.set');

    expect(await activeFlagsOf(userId)).toHaveLength(1);
  });

  it('keeps the flag when the only other limit of the type cannot be evaluated', async () => {
    const userId = await withDepositLimits([DAILY_NEAR, WEEKLY_FAR]);
    await evaluateUser(monitorWithSpend(SPEND), userId, 'wallet.deposit.completed');
    await db.drizzle.db
      .update(userLimit)
      .set({ currency: null })
      .where(eq(userLimit.period, 'daily'));

    await evaluateUser(
      monitorWithSpend({ 'weekly:EUR': '10.00' }),
      userId,
      'wallet.deposit.completed',
    );

    expect(await activeFlagsOf(userId)).toHaveLength(1);
  });
});

describe('limit threshold flag on a deposit limit', () => {
  it('raises the flag at exactly 80% of a daily deposit limit', async () => {
    const userId = randomUUID();
    await db.drizzle.db.insert(userLimit).values({
      userId,
      type: 'deposit',
      amount: '100.00',
      currency: 'USD',
      period: 'daily',
    });

    await evaluateUser(
      monitorWithSpend({ 'daily:USD': '80.00' }),
      userId,
      'wallet.deposit.completed',
    );

    const [flag] = await flagsOf(userId);
    expect(flag?.flagType).toBe('limit_threshold');
    expect(flag?.limitType).toBe('deposit');
    expect(LimitThresholdDetailSchema.parse(flag?.detail)).toMatchObject({
      actual: '80.00',
      period: 'daily',
      pct: 80,
    });
  });
});

describe('concurrent limit threshold raises', () => {
  it('keeps one active flag when several evaluations raise it at once', async () => {
    const userId = await withDepositLimits([DAILY_NEAR]);
    const monitor = monitorWithSpend(SPEND);

    await Promise.all(
      Array.from({ length: 8 }, () => evaluateUser(monitor, userId, 'wallet.deposit.completed')),
    );

    const flags = await activeFlagsOf(userId);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.limitType).toBe('deposit');
  });

  it('keeps one active flag without a limit type when several raises land at once', async () => {
    const monitor = monitorWithSpend({});
    const userId = randomUUID();

    await Promise.all(
      Array.from({ length: 8 }, () => evaluateUser(monitor, userId, 'rg.exclusion.login_blocked')),
    );

    const flags = await activeFlagsOf(userId);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.flagType).toBe('self_excluded_login');
  });
});
