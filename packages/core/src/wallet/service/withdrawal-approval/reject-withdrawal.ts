import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { type TransactionResult, QUEUED_WITHDRAWAL_STATUSES } from '../../contract/index.js';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { lockWallet } from '../shared/lock-wallet.js';
import { userIdForWallet } from '../shared/user-id-for-wallet.js';
import { WithdrawalNotFoundError } from '../withdrawal/withdrawal.errors.js';
import { recordHoldRefund } from './finalize-failed-withdrawal.js';
import { assertWithdrawalIn } from './flip-to-processing.js';

export async function rejectWithdrawal(
  deps: WalletDeps,
  {
    adminId,
    withdrawalId,
    reason,
    meta,
  }: {
    adminId: User['id'];
    withdrawalId: WalletTransaction['id'];
    reason: string;
    meta?: ClientMeta;
  },
): Promise<TransactionResult> {
  const reviewedAt = new Date();

  const tx = await deps.drizzle.db.transaction(async (txn) => {
    const owner = findOneOrThrow(
      await txn
        .select({ walletId: walletTransaction.walletId })
        .from(walletTransaction)
        .where(eq(walletTransaction.id, withdrawalId)),
      new WithdrawalNotFoundError(withdrawalId),
    );
    await lockWallet(txn, owner.walletId);
    const current = findOneOrThrow(
      await txn
        .select()
        .from(walletTransaction)
        .where(eq(walletTransaction.id, withdrawalId))
        .for('update'),
      new WithdrawalNotFoundError(withdrawalId),
    );
    assertWithdrawalIn(current, QUEUED_WITHDRAWAL_STATUSES);
    const updated = findOneOrThrow(
      await txn
        .update(walletTransaction)
        .set({ status: 'rejected', reviewedBy: adminId, reviewedAt, reviewReason: reason })
        .where(eq(walletTransaction.id, withdrawalId))
        .returning(),
      new WithdrawalNotFoundError(withdrawalId),
    );

    await recordHoldRefund(txn, updated);

    const userId = await userIdForWallet(deps, updated.walletId, txn);
    await deps.events.emitInTransaction(txn, 'wallet.withdrawal.rejected', {
      userId,
      playerId: await deps.identityReader.getPlayerIdByUserId(userId, txn),
      amount: updated.amount,
      currency: updated.currency,
      transactionId: updated.id,
      adminId,
      reason,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return updated;
  });

  return { transactionId: tx.id, status: 'rejected' };
}
