import { sql, and, eq, gte } from 'drizzle-orm';
import type { DrizzleDb } from '@openora/core/server';
import { type Wallet, walletBalance } from '../../schema/index.js';
import { balanceKey } from './balance-key.js';

export function debitWalletBalance(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  currency: string,
  amount: string,
) {
  return txn
    .update(walletBalance)
    .set({ amount: sql`${walletBalance.amount} - ${amount}::numeric` })
    .where(
      and(
        eq(walletBalance.walletId, walletId),
        eq(walletBalance.currency, balanceKey(currency)),
        gte(walletBalance.amount, amount),
      ),
    )
    .returning({ amount: walletBalance.amount });
}
