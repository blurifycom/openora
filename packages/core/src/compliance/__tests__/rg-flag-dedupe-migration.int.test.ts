import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate } from '../migrate.js';
import { rgFlag } from '../schema/index.js';

const ACTIVE_FLAG_INDEX = 'rg_flag_active_user_id_flag_type_limit_type_key';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
});

afterEach(async () => {
  await db.drop();
});

async function rewindToBeforeActiveFlagIndex() {
  await db.drizzle.db.execute(sql.raw(`DROP INDEX ${ACTIVE_FLAG_INDEX}`));
  await db.drizzle.db.execute(sql`
    DELETE FROM drizzle.__drizzle_migrations_compliance
    WHERE created_at IN (
      SELECT created_at FROM drizzle.__drizzle_migrations_compliance
      ORDER BY created_at DESC
      LIMIT 1
    )
  `);
}

async function waitForMigrationBlockedOnLock() {
  for (;;) {
    const { rows } = await db.drizzle.db.execute(
      sql`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (rows.length > 0) {
      return;
    }
  }
}

describe('active rg flag index migration', () => {
  it('keeps the oldest active flag per player, type and limit and builds the index', async () => {
    await rewindToBeforeActiveFlagIndex();
    const userId = randomUUID();
    const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
    await db.drizzle.db.insert(rgFlag).values([
      { userId, flagType: 'limit_threshold', limitType: 'deposit', flaggedAt: at(2) },
      { userId, flagType: 'limit_threshold', limitType: 'deposit', flaggedAt: at(1) },
      { userId, flagType: 'session_time', limitType: null, flaggedAt: at(3) },
      { userId, flagType: 'session_time', limitType: null, flaggedAt: at(4) },
      { userId, flagType: 'limit_threshold', limitType: 'loss', flaggedAt: at(5) },
    ]);

    await migrate(db.url);

    const flags = await db.drizzle.db
      .select({
        flagType: rgFlag.flagType,
        limitType: rgFlag.limitType,
        status: rgFlag.status,
        flaggedAt: rgFlag.flaggedAt,
        cleared: sql<boolean>`${rgFlag.clearedAt} IS NOT NULL`,
      })
      .from(rgFlag)
      .where(eq(rgFlag.userId, userId))
      .orderBy(asc(rgFlag.flaggedAt));
    expect(flags).toEqual([
      {
        flagType: 'limit_threshold',
        limitType: 'deposit',
        status: 'active',
        flaggedAt: at(1),
        cleared: false,
      },
      {
        flagType: 'limit_threshold',
        limitType: 'deposit',
        status: 'cleared',
        flaggedAt: at(2),
        cleared: true,
      },
      {
        flagType: 'session_time',
        limitType: null,
        status: 'active',
        flaggedAt: at(3),
        cleared: false,
      },
      {
        flagType: 'session_time',
        limitType: null,
        status: 'cleared',
        flaggedAt: at(4),
        cleared: true,
      },
      {
        flagType: 'limit_threshold',
        limitType: 'loss',
        status: 'active',
        flaggedAt: at(5),
        cleared: false,
      },
    ]);
    await expect(
      db.drizzle.db.insert(rgFlag).values({ userId, flagType: 'session_time', limitType: null }),
    ).rejects.toMatchObject({ cause: { code: '23505', constraint: ACTIVE_FLAG_INDEX } });
  });

  it('waits for a duplicate an old replica is still writing and clears it before building the index', async () => {
    await rewindToBeforeActiveFlagIndex();
    const userId = randomUUID();
    await db.drizzle.db
      .insert(rgFlag)
      .values({ userId, flagType: 'session_time', limitType: null });
    const oldReplica = new Pool({ connectionString: db.url, max: 1 });
    const writer = await oldReplica.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        `INSERT INTO rg_flag (user_id, flag_type, limit_type) VALUES ($1, 'session_time', NULL)`,
        [userId],
      );

      const migrating = migrate(db.url);
      await waitForMigrationBlockedOnLock();
      await writer.query('COMMIT');
      await migrating;
    } finally {
      writer.release();
      await oldReplica.end();
    }

    const active = await db.drizzle.db
      .select({ id: rgFlag.id })
      .from(rgFlag)
      .where(sql`${rgFlag.userId} = ${userId} AND ${rgFlag.status} = 'active'`);
    expect(active).toHaveLength(1);
  });
});
