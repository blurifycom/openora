import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { ledgerUserLimit, wallet, walletTransaction, type Wallet } from '../../schema/index.js';
import { LedgerRgLimitsService } from '../ledger-rg-limits.service.js';

const DEPOSIT_LIMIT = '150';
const DEPOSIT = '120';

let db: TestDb;
let concurrentWriter: Pool;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
  concurrentWriter = new Pool({ connectionString: db.url, max: 1 });
});

afterEach(async () => {
  await concurrentWriter.end();
  await db.drop();
});

async function seedPlayerWithDailyDepositLimit() {
  const userId: User['id'] = randomUUID();
  const [[walletRow]] = await Promise.all([
    db.drizzle.db.insert(wallet).values({ userId, currency: 'USD' }).returning(),
    db.drizzle.db.insert(ledgerUserLimit).values({
      limitId: randomUUID(),
      userId,
      type: 'deposit',
      period: 'daily',
      amount: DEPOSIT_LIMIT,
      currency: 'USD',
      changedAt: new Date(),
    }),
  ]);
  if (!walletRow) {
    throw new Error('seedPlayerWithDailyDepositLimit: no wallet row');
  }
  return { userId, walletId: walletRow.id };
}

async function commitDepositFromAnotherTransaction(walletId: Wallet['id']) {
  await concurrentWriter.query(
    `INSERT INTO wallet_transaction (wallet_id, type, amount, currency, status, balance_after)
     VALUES ($1, 'deposit', $2, 'USD', 'completed', $2)`,
    [walletId, DEPOSIT],
  );
}

describe('deposit limit spend read after the per-player lock', () => {
  it('counts a deposit committed by a transaction that started after the checking one', async () => {
    const { userId, walletId } = await seedPlayerWithDailyDepositLimit();
    const service = new LedgerRgLimitsService(db.drizzle, undefined);

    const decision = await db.drizzle.db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      await commitDepositFromAnotherTransaction(walletId);
      return service.checkDeposit(tx, userId, DEPOSIT, 'USD');
    });

    expect(decision).toMatchObject({ allowed: false, limitType: 'deposit', currency: 'USD' });
    expect(decision.allowed ? null : moneyCompare(decision.used, DEPOSIT)).toBe(0);
  });

  it('counts a deposit reviewed on an application clock ahead of the database', async () => {
    const { userId, walletId } = await seedPlayerWithDailyDepositLimit();
    await db.drizzle.db.insert(walletTransaction).values({
      walletId,
      type: 'deposit',
      amount: DEPOSIT,
      currency: 'USD',
      status: 'completed',
      balanceAfter: DEPOSIT,
      reviewedAt: sql`now() + interval '2 seconds'`,
    });
    const service = new LedgerRgLimitsService(db.drizzle, undefined);

    const decision = await db.drizzle.db.transaction((tx) =>
      service.checkDeposit(tx, userId, DEPOSIT, 'USD'),
    );

    expect(decision.allowed).toBe(false);
  });
});
