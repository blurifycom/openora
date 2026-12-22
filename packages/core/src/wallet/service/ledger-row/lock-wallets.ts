import { inArray, asc, eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { wallet, type Wallet } from '../../schema/index.js';
import { balanceKey } from '../shared/balance-key.js';

export async function lockWallets(
  tx: unknown,
  { userIds }: { userIds: readonly string[] },
): Promise<void> {
  if (userIds.length === 0) {
    return;
  }
  await (tx as DrizzleDb)
    .select({ id: wallet.id })
    .from(wallet)
    .where(inArray(wallet.userId, [...new Set(userIds)]))
    .orderBy(asc(wallet.userId))
    .for('update');
}

export async function selectWallet(
  txn: DrizzleDb,
  userId: Uuid,
  lock: boolean,
): Promise<Wallet | undefined> {
  const query = txn.select().from(wallet).where(eq(wallet.userId, userId));
  const [row] = lock ? await query.for('no key update') : await query;
  return row;
}

export async function resolveOrOpenWallet(
  txn: DrizzleDb,
  userId: Uuid,
  currency: string,
  lock: boolean,
): Promise<Wallet | undefined> {
  const existing = await selectWallet(txn, userId, lock);
  if (existing) {
    return existing;
  }
  const [created] = await txn
    .insert(wallet)
    .values({ userId, currency: balanceKey(currency) })
    .onConflictDoNothing()
    .returning();
  if (created) {
    return created;
  }
  return selectWallet(txn, userId, lock);
}
