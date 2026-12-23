import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { walletTransaction } from '../schema/index.js';

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(() => db.drop());

describe('the withdrawals decided since a moment', () => {
  it('are found by review time next to the queued ones, without reading every withdrawal', async () => {
    const plan = await db.drizzle.db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const isWithdrawal = eq(walletTransaction.type, 'withdrawal');
      const queue = tx
        .select({ id: walletTransaction.id })
        .from(walletTransaction)
        .where(
          or(
            and(isWithdrawal, inArray(walletTransaction.status, ['pending'])),
            and(
              isWithdrawal,
              inArray(walletTransaction.status, ['completed', 'rejected']),
              gte(walletTransaction.reviewedAt, new Date()),
            ),
          ),
        );
      const { rows } = await tx.execute(sql`explain (costs off) ${queue}`);
      return rows.map((row) => String(row['QUERY PLAN'])).join('\n');
    });

    expect(plan).toContain('wallet_transaction_withdrawal_reviewed_at_idx');
  });
});
