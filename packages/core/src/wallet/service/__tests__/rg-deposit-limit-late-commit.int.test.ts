import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RgLimitExceededError, type PaymentAdapter, type User } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, type TestDb } from '@openora/core/testing';
import {
  makeAuditWriter,
  makeEventBus,
  makeIdentityReader,
  makePaymentProviderRegistry,
  makeWithdrawalPorts,
  mock,
} from './mock.js';
import { migrate } from '../../migrate.js';
import { ledgerUserLimit, wallet, walletTransaction, type Wallet } from '../../schema/index.js';
import { createLedgerRgLimits } from '../ledger-rg-limits/create-ledger-rg-limits.js';
import { depositSlotKey } from '../deposit/deposit-hold-reason.js';
import { deposit } from '../deposit/deposit.js';
import { type WalletDeps } from '../shared/deps.js';

const DEPOSIT_LIMIT = '150';
const DEPOSIT = '120';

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

function concurrentDb() {
  return drizzle(concurrentPool, { casing: 'snake_case' });
}

async function commitDepositFromAnotherTransaction(walletId: Wallet['id']) {
  await concurrentDb().insert(walletTransaction).values({
    walletId,
    type: 'deposit',
    amount: DEPOSIT,
    currency: 'USD',
    status: 'completed',
    balanceAfter: DEPOSIT,
  });
}

function makeWalletService(rgLimits: ReturnType<typeof createLedgerRgLimits>) {
  return {
    ...makeWithdrawalPorts(),
    drizzle: db.drizzle,
    events: makeEventBus(),
    payment: mock<PaymentAdapter>({
      processDeposit: async () => ({ externalId: randomUUID(), status: 'completed' }),
    }),
    paymentProviders: makePaymentProviderRegistry(),
    audit: makeAuditWriter(),
    identityReader: makeIdentityReader(),
    rgLimits,
  } satisfies WalletDeps;
}

async function holdDepositSlot(userId: User['id']) {
  const holder = await concurrentPool.connect();
  await holder.query('select pg_advisory_lock(hashtext($1))', [depositSlotKey(userId)]);
  return holder;
}

async function untilADepositWaitsOnTheSlot(holder: PoolClient): Promise<void> {
  const { rows } = await holder.query<{ waiting: boolean }>(
    `select exists (select 1 from pg_locks where locktype = 'advisory' and not granted
       and database = (select oid from pg_database where datname = current_database())) as waiting`,
  );
  if (!rows[0]?.waiting) {
    return untilADepositWaitsOnTheSlot(holder);
  }
}

async function releaseDepositSlot(holder: PoolClient, userId: User['id']) {
  await holder.query('select pg_advisory_unlock(hashtext($1))', [depositSlotKey(userId)]);
  holder.release();
}

describe('deposit limit spend read after the per-player lock', () => {
  it('refuses a deposit whose transaction started before a competing deposit committed', async () => {
    const { userId, walletId } = await seedPlayerWithDailyDepositLimit();
    const wallets = makeWalletService(createLedgerRgLimits(db.drizzle, undefined));
    const holder = await holdDepositSlot(userId);

    const waiting = deposit(wallets, { userId, amount: DEPOSIT, currency: 'USD' }).then(
      () => null,
      (error: unknown) => error,
    );
    try {
      await untilADepositWaitsOnTheSlot(holder);
      await commitDepositFromAnotherTransaction(walletId);
    } finally {
      await releaseDepositSlot(holder, userId);
    }

    const refusal = await waiting;
    expect(refusal).toBeInstanceOf(RgLimitExceededError);
    expect(refusal instanceof RgLimitExceededError && refusal.data).toMatchObject({
      limitType: 'deposit',
      currency: 'USD',
    });
    const deposits = await db.drizzle.db
      .select({ amount: walletTransaction.amount })
      .from(walletTransaction)
      .where(and(eq(walletTransaction.walletId, walletId), eq(walletTransaction.type, 'deposit')));
    expect(deposits).toHaveLength(1);
  });

  it('counts a deposit committed by a transaction that started after the checking one', async () => {
    const { userId, walletId } = await seedPlayerWithDailyDepositLimit();
    const service = createLedgerRgLimits(db.drizzle, undefined);

    const decision = await db.drizzle.db.transaction(async (tx) => {
      await commitDepositFromAnotherTransaction(walletId);
      return service.checkDeposit(tx, userId, DEPOSIT, 'USD');
    });

    expect(decision).toMatchObject({ allowed: false, limitType: 'deposit', currency: 'USD' });
    expect(decision.allowed ? null : moneyCompare(decision.used, DEPOSIT)).toBe(0);
  });

  it('counts a held deposit released by a transaction that started after the checking one', async () => {
    const { userId, walletId } = await seedPlayerWithDailyDepositLimit();
    const [held] = await db.drizzle.db
      .insert(walletTransaction)
      .values({
        walletId,
        type: 'deposit',
        amount: DEPOSIT,
        currency: 'USD',
        status: 'on_hold',
        createdAt: sql`now() - interval '2 days'`,
      })
      .returning({ id: walletTransaction.id });
    const service = createLedgerRgLimits(db.drizzle, undefined);

    const decision = await db.drizzle.db.transaction(async (tx) => {
      await concurrentDb()
        .update(walletTransaction)
        .set({ status: 'completed', reviewedAt: sql`now()` })
        .where(eq(walletTransaction.id, held?.id ?? ''));
      return service.checkDeposit(tx, userId, DEPOSIT, 'USD');
    });

    expect(decision.allowed).toBe(false);
  });

  it('refuses the next deposit once a daily deposit limit is lowered to 0 after a deposit', async () => {
    const { userId, walletId } = await seedPlayerWithDailyDepositLimit();
    await commitDepositFromAnotherTransaction(walletId);
    const service = createLedgerRgLimits(db.drizzle, undefined);
    const control = await db.drizzle.db.transaction((tx) =>
      service.checkDeposit(tx, userId, '10', 'USD'),
    );
    expect(control.allowed).toBe(true);
    await db.drizzle.db
      .update(ledgerUserLimit)
      .set({ amount: '0' })
      .where(eq(ledgerUserLimit.userId, userId));

    const decision = await db.drizzle.db.transaction((tx) =>
      service.checkDeposit(tx, userId, '10', 'USD'),
    );

    expect(decision).toMatchObject({ allowed: false, limitType: 'deposit', currency: 'USD' });
  });
});
