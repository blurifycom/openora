import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { Pool, type PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { limitSlotKey, type User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { ledgerSessionLimit } from '../../schema/index.js';
import { LedgerRgLimitsService } from '../ledger-rg-limits.service.js';

let db: TestDb;
let concurrentPool: Pool;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
  concurrentPool = new Pool({ connectionString: db.url, max: 2 });
});

afterEach(async () => {
  await concurrentPool.end();
  await db.drop();
});

const sessionSlot = (userId: User['id']) => limitSlotKey(userId, 'session', 'session');

async function seedOneMinuteLimit(
  userId: User['id'],
  { startedMsAgo, endsInMs = null }: { startedMsAgo: number; endsInMs?: number | null },
) {
  await db.drizzle.db.insert(ledgerSessionLimit).values({
    userId,
    limitId: randomUUID(),
    minutes: 1,
    startedAt: sql`clock_timestamp() - ${startedMsAgo} * interval '1 millisecond'`,
    endsAt:
      endsInMs === null ? null : sql`clock_timestamp() + ${endsInMs} * interval '1 millisecond'`,
  });
}

async function holdSessionSlot(userId: User['id']) {
  const holder = await concurrentPool.connect();
  await holder.query('select pg_advisory_lock(hashtext($1))', [sessionSlot(userId)]);
  return holder;
}

async function untilAStakeWaitsOnTheSlot(holder: PoolClient): Promise<void> {
  const { rows } = await holder.query<{ waiting: boolean }>(
    `select exists (select 1 from pg_locks where locktype = 'advisory' and not granted
       and database = (select oid from pg_database where datname = current_database())) as waiting`,
  );
  if (!rows[0]?.waiting) {
    return untilAStakeWaitsOnTheSlot(holder);
  }
}

async function untilTheLimitRunsOut(holder: PoolClient, userId: User['id']): Promise<void> {
  const { rows } = await holder.query<{ over: boolean }>(
    `select clock_timestamp() >= started_at + interval '1 minute' as over
       from ledger_session_limit where user_id = $1`,
    [userId],
  );
  if (!rows[0]?.over) {
    return untilTheLimitRunsOut(holder, userId);
  }
}

async function releaseSessionSlot(holder: PoolClient, userId: User['id']) {
  await holder.query('select pg_advisory_unlock(hashtext($1))', [sessionSlot(userId)]);
  holder.release();
}

const checkStake = (service: LedgerRgLimitsService, userId: User['id']) =>
  db.drizzle.db.transaction((tx) => service.checkWager(tx, userId, '1', 'USD'));

describe('session limit read against the clock after the slot lock', () => {
  it('refuses a stake that waited on the slot until the limit ran out', async () => {
    const userId: User['id'] = randomUUID();
    await seedOneMinuteLimit(userId, { startedMsAgo: 58_500 });
    const service = new LedgerRgLimitsService(db.drizzle, undefined);
    const holder = await holdSessionSlot(userId);

    const decision = checkStake(service, userId);
    try {
      await untilAStakeWaitsOnTheSlot(holder);
      await untilTheLimitRunsOut(holder, userId);
    } finally {
      await releaseSessionSlot(holder, userId);
    }

    expect(await decision).toMatchObject({
      allowed: false,
      limitType: 'session',
      limit: '1',
      used: '1',
    });
  });

  it('refuses once the last sign-in has expired, with time left on the limit', async () => {
    const userId: User['id'] = randomUUID();
    await seedOneMinuteLimit(userId, { startedMsAgo: 1_000, endsInMs: -1 });
    const service = new LedgerRgLimitsService(db.drizzle, undefined);

    expect(await checkStake(service, userId)).toMatchObject({
      allowed: false,
      limitType: 'session',
    });
  });

  it('accepts while the sign-in is active and the limit has time left', async () => {
    const userId: User['id'] = randomUUID();
    await seedOneMinuteLimit(userId, { startedMsAgo: 1_000, endsInMs: 60_000 });
    const service = new LedgerRgLimitsService(db.drizzle, undefined);

    expect(await checkStake(service, userId)).toEqual({ allowed: true });
  });
});
