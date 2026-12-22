import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { User } from '@openora/core/contracts';
import { moneyEquals } from '@openora/core/server';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { LimitThresholdDetailSchema } from '../../contract/index.js';
import { migrate } from '../../migrate.js';
import { rgFlag, userLimit } from '../../schema/index.js';
import type { RgMonitorDeps } from '../rg-monitoring/deps.js';
import { evaluateUser } from '../rg-monitoring/evaluate-user.js';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
});

afterEach(async () => {
  await db.drop();
});

const MONEY_LIMIT_TYPES = ['deposit', 'loss', 'wager'] as const;

function monitorWithSpend(spend: string) {
  return {
    drizzle: db.drizzle,
    ledger: { spendFor: async () => spend },
    directory: null,
  };
}

function monitorWithSpendByType(spends: Partial<Record<string, string>>): RgMonitorDeps {
  return {
    drizzle: db.drizzle,
    ledger: { spendFor: async (_tx, _userId, type) => spends[type] ?? '0' },
    directory: null,
  };
}

async function insertLimit(
  userId: User['id'],
  type: (typeof MONEY_LIMIT_TYPES)[number],
  amount: string,
  period: 'daily' | 'weekly' = 'daily',
) {
  const [row] = await db.drizzle.db
    .insert(userLimit)
    .values({ userId, type, amount, currency: 'EUR', period })
    .returning({ id: userLimit.id });
  return row?.id ?? '';
}

async function flagsOf(userId: User['id']) {
  return db.drizzle.db
    .select()
    .from(rgFlag)
    .where(and(eq(rgFlag.userId, userId), eq(rgFlag.flagType, 'limit_threshold')));
}

describe('limit threshold flag on a limit of 0', () => {
  it.each(MONEY_LIMIT_TYPES)(
    'keeps the active %s flag, updated in place at pct 100, after the limit drops to 0',
    async (type) => {
      const userId = randomUUID();
      const limitId = await insertLimit(userId, type, '25.00');
      const monitor = monitorWithSpend('20.70');

      await evaluateUser(monitor, userId, 'rg.limit.set');
      const [raised] = await flagsOf(userId);
      expect(raised?.status).toBe('active');

      await db.drizzle.db.update(userLimit).set({ amount: '0' }).where(eq(userLimit.id, limitId));
      await evaluateUser(monitor, userId, 'rg.limit.set');

      const flags = await flagsOf(userId);
      expect(flags).toHaveLength(1);
      expect(flags[0]?.id).toBe(raised?.id);
      expect(flags[0]?.status).toBe('active');
      expect(flags[0]?.limitType).toBe(type);
      const detail = LimitThresholdDetailSchema.parse(flags[0]?.detail);
      expect(detail.pct).toBe(100);
      expect(detail.actual).toBe('20.70');
      expect(moneyEquals(String(detail.limit), '0')).toBe(true);
    },
  );

  it('raises the flag when a limit is set straight to 0 with usage in the period', async () => {
    const userId = randomUUID();
    await insertLimit(userId, 'wager', '0');

    await evaluateUser(monitorWithSpend('0.01'), userId, 'rg.limit.set');

    const flags = await flagsOf(userId);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.status).toBe('active');
    expect(LimitThresholdDetailSchema.parse(flags[0]?.detail).pct).toBe(100);
  });

  it('raises no flag for a limit of 0 with no usage', async () => {
    const userId = randomUUID();
    await insertLimit(userId, 'deposit', '0');

    await evaluateUser(monitorWithSpend('0'), userId, 'rg.limit.set');

    expect(await flagsOf(userId)).toHaveLength(0);
  });

  it('raises no flag for a loss limit of 0 while the player is net up', async () => {
    const userId = randomUUID();
    await insertLimit(userId, 'loss', '0');

    await evaluateUser(monitorWithSpend('-5.00'), userId, 'rg.limit.set');

    expect(await flagsOf(userId)).toHaveLength(0);
  });

  it('leaves exactly one active flag after two evaluations in a row', async () => {
    const userId = randomUUID();
    await insertLimit(userId, 'loss', '0');
    const monitor = monitorWithSpend('3.50');

    await evaluateUser(monitor, userId, 'rg.limit.set');
    await evaluateUser(monitor, userId, 'rg.limit.set');

    const flags = await flagsOf(userId);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.status).toBe('active');
  });

  it('raises a wager flag at 90% and no loss flag for a loss limit of 0 while the player is net up', async () => {
    const userId = randomUUID();
    await insertLimit(userId, 'wager', '10.00');
    await insertLimit(userId, 'loss', '0');

    await evaluateUser(
      monitorWithSpendByType({ wager: '9.00', loss: '-9.00' }),
      userId,
      'rg.limit.set',
    );

    const flags = await flagsOf(userId);
    expect(flags.map((flag) => flag.limitType)).toEqual(['wager']);
    expect(LimitThresholdDetailSchema.parse(flags[0]?.detail).pct).toBe(90);
  });

  it.each([
    { order: 'daily first', periods: ['daily', 'weekly'] },
    { order: 'weekly first', periods: ['weekly', 'daily'] },
  ] as const)(
    'keeps one active wager flag at 100% for a daily limit of 0 beside a weekly limit of 1000, $order',
    async ({ periods }) => {
      const userId = randomUUID();
      const limitIds: Partial<Record<'daily' | 'weekly', string>> = {};
      for (const period of periods) {
        limitIds[period] = await insertLimit(
          userId,
          'wager',
          period === 'daily' ? '25.00' : '1000.00',
          period,
        );
      }
      const monitor = monitorWithSpend('21.00');

      await evaluateUser(monitor, userId, 'rg.limit.set');
      expect(await flagsOf(userId)).toHaveLength(1);

      await db.drizzle.db
        .update(userLimit)
        .set({ amount: '0' })
        .where(eq(userLimit.id, limitIds.daily ?? ''));
      await evaluateUser(monitor, userId, 'rg.limit.set');

      const flags = await flagsOf(userId);
      expect(flags).toHaveLength(1);
      expect(flags[0]?.status).toBe('active');
      const detail = LimitThresholdDetailSchema.parse(flags[0]?.detail);
      expect(detail).toMatchObject({ pct: 100, period: 'daily' });
      expect(moneyEquals(String(detail.limit), '0')).toBe(true);
    },
  );
});
