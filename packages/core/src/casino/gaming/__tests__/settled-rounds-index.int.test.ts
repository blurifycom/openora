import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { gameRound } from '../schema/index.js';

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(() => db.drop());

describe('the latest settled rounds with a stake', () => {
  it('come from an index in order, with no sort', async () => {
    const plan = await db.drizzle.db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      await tx.execute(sql`set local enable_sort = off`);
      const latest = tx
        .select({ id: gameRound.id })
        .from(gameRound)
        .where(and(eq(gameRound.status, 'completed'), gt(gameRound.betAmount, '0')))
        .orderBy(
          desc(sql`coalesce(${gameRound.endedAt}, ${gameRound.startedAt})`),
          desc(gameRound.id),
        )
        .limit(12);
      const { rows } = await tx.execute(sql`explain (costs off) ${latest}`);
      return rows.map((row) => String(row['QUERY PLAN'])).join('\n');
    });

    expect(plan).toContain('game_round_settled_at_id_idx');
    expect(plan).not.toContain('Sort');
  });
});
