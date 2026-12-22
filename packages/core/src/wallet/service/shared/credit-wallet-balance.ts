import { sql, eq } from 'drizzle-orm';
import type { DrizzleDb } from '@openora/core/server';
import {
  type Wallet,
  walletBalance,
  type WalletTransaction,
  walletTransaction,
} from '../../schema/index.js';
import { balanceKey } from './balance-key.js';

export function creditWalletBalance(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  currency: string,
  amount: string,
) {
  return txn
    .insert(walletBalance)
    .values({ walletId, currency: balanceKey(currency), amount })
    .onConflictDoUpdate({
      target: [walletBalance.walletId, walletBalance.currency],
      set: {
        amount: sql`${walletBalance.amount} + ${amount}::numeric`,
        updatedAt: new Date(),
      },
    })
    .returning({ amount: walletBalance.amount });
}

export async function stampBalanceAfter(
  txn: DrizzleDb,
  transactionId: WalletTransaction['id'],
  balanceAfter: string,
): Promise<void> {
  await txn
    .update(walletTransaction)
    .set({ balanceAfter })
    .where(eq(walletTransaction.id, transactionId));
}

export async function creditAndStampBalance(
  txn: DrizzleDb,
  transactionId: WalletTransaction['id'],
  walletId: Wallet['id'],
  currency: string,
  amount: string,
): Promise<void> {
  const [credited] = await creditWalletBalance(txn, walletId, currency, amount);
  if (credited) {
    await stampBalanceAfter(txn, transactionId, credited.amount);
  }
}
