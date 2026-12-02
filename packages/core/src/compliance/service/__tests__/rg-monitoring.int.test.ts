import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { User } from '@openora/core/contracts';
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

function monitorWithSpend(spendByCurrency: Record<string, string>) {
  return new RgMonitoringService({
    drizzle: db.drizzle,
    ledger: {
      spendFor: async (_db, _userId, _type, _period, _from, currency) =>
        spendByCurrency[currency] ?? '0',
    },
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

    await monitorWithSpend({ USD: '20.70' }).evaluateUser(userId, 'gaming.round.ended');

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

    await monitorWithSpend({ EUR: '45.00' }).evaluateUser(userId, 'wallet.deposit.completed');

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
