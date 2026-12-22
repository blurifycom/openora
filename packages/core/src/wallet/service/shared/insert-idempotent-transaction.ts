import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { User } from '@openora/core/contracts';
import { moneyEquals, type DrizzleTx, type DrizzleDb } from '@openora/core/server';
import type { ManualAdjustmentDirection } from '../../contract/index.js';
import { type WalletTransaction, type Wallet, walletTransaction } from '../../schema/index.js';
import type { WalletDeps } from './deps.js';
import { type ReferenceSnapshot, referenceSnapshot } from './reference-snapshot.js';
import { IdempotencyKeyReuseError } from './shared.errors.js';

export function namespacedIdempotencyKey(namespace: string, rawKey: string): string {
  if (namespace.includes(':')) {
    throw new RangeError(`idempotency namespace must not contain ':' (got ${namespace})`);
  }
  const hex = createHash('sha256').update(`${namespace}:${rawKey}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

export function assertSameIdempotentRequest(
  existing: WalletTransaction,
  amount: string,
  currency: string,
): void {
  if (
    !moneyEquals(existing.amount, amount) ||
    existing.currency.toUpperCase() !== currency.toUpperCase()
  ) {
    throw new IdempotencyKeyReuseError();
  }
}

export async function insertIdempotentTransaction(
  deps: WalletDeps,
  txn: DrizzleTx,
  {
    namespace,
    userId,
    walletId,
    rawIdempotencyKey,
    amount,
    currency,
    values,
  }: {
    namespace: string;
    userId: User['id'];
    walletId: Wallet['id'];
    rawIdempotencyKey: string | undefined;
    amount: string;
    currency: string;
    values: Omit<
      typeof walletTransaction.$inferInsert,
      'idempotencyKey' | 'direction' | keyof ReferenceSnapshot
    > & {
      direction: ManualAdjustmentDirection;
    };
  },
): Promise<{ row: WalletTransaction; replayed: boolean }> {
  const idempotencyKey = rawIdempotencyKey
    ? namespacedIdempotencyKey(namespace, rawIdempotencyKey)
    : undefined;

  const reference = await referenceSnapshot(deps, txn, { userId, amount, currency });
  const insertQuery = txn
    .insert(walletTransaction)
    .values({ ...values, ...reference, idempotencyKey: idempotencyKey ?? null });
  const [row] = idempotencyKey
    ? await insertQuery.onConflictDoNothing().returning()
    : await insertQuery.returning();

  if (row) {
    return { row, replayed: false };
  }

  if (!idempotencyKey) {
    throw new Error(`wallet ${namespace}: insert returned no row`);
  }
  const winner = await findByIdempotencyKey(txn, walletId, idempotencyKey);
  if (!winner) {
    throw new Error(
      `wallet ${namespace}: idempotency conflict but no row found (key=${rawIdempotencyKey})`,
    );
  }
  assertSameIdempotentRequest(winner, amount, currency);
  return { row: winner, replayed: true };
}

export async function findByIdempotencyKey(
  txn: DrizzleDb | DrizzleTx,
  walletId: Wallet['id'],
  idempotencyKey: string,
) {
  const [existing] = await txn
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.walletId, walletId),
        eq(walletTransaction.idempotencyKey, idempotencyKey),
      ),
    );
  return existing;
}
