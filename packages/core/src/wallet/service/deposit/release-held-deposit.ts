import { eq, and, sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type WalletTransaction, walletTransaction, wallet } from '../../schema/index.js';
import { creditAndStampBalance } from '../shared/credit-wallet-balance.js';
import type { WalletDeps } from '../shared/deps.js';
import { depositHoldReason } from './deposit-hold-reason.js';
import { HeldDepositNotFoundError, DepositStillHeldError } from './deposit.errors.js';

export async function releaseHeldDeposit(
  deps: WalletDeps,
  txn: DrizzleTx,
  depositId: WalletTransaction['id'],
  adminId: User['id'],
): Promise<{ userId: User['id']; amount: string; currency: string }> {
  const [held] = await txn
    .select({
      walletId: walletTransaction.walletId,
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
      userId: wallet.userId,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(walletTransaction.id, depositId),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'on_hold'),
      ),
    )
    .for('update', { of: walletTransaction });
  if (!held) {
    throw new HeldDepositNotFoundError();
  }
  if (!deps.depositHold) {
    throw new DepositStillHeldError('no deposit hold policy is bound to re-check it');
  }
  const reason = await depositHoldReason(deps, txn, held.userId, held);
  if (reason !== null) {
    throw new DepositStillHeldError(reason);
  }
  await txn
    .update(walletTransaction)
    .set({ status: 'completed', reviewedBy: adminId, reviewedAt: sql`now()` })
    .where(eq(walletTransaction.id, depositId));
  await creditAndStampBalance(txn, depositId, held.walletId, held.currency, held.amount);
  return { userId: held.userId, amount: held.amount, currency: held.currency };
}
