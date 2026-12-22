import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import {
  WithdrawalNotPendingError,
  WithdrawalNotFoundError,
} from '../withdrawal/withdrawal.errors.js';
import { approvalBlock } from './approval-block.js';
import { restoreQueued } from './restore-queued.js';

export function assertWithdrawalIn(
  row: WalletTransaction,
  statuses: readonly WalletTransaction['status'][],
) {
  if (row.type !== 'withdrawal' || !statuses.includes(row.status)) {
    throw new WithdrawalNotPendingError();
  }
}

export async function flipToProcessing({
  txn,
  withdrawalId,
  adminId,
  from,
  reviewReason,
  autoApprovalPivotAmount,
}: {
  txn: DrizzleTx;
  withdrawalId: WalletTransaction['id'];
  adminId: User['id'] | null;
  from: readonly WalletTransaction['status'][];
  reviewReason?: WalletTransaction['reviewReason'];
  autoApprovalPivotAmount?: string;
}): Promise<{ queued: WalletTransaction; flipped: WalletTransaction }> {
  const current = findOneOrThrow(
    await txn
      .select()
      .from(walletTransaction)
      .where(eq(walletTransaction.id, withdrawalId))
      .for('update'),
    new WithdrawalNotFoundError(withdrawalId),
  );
  assertWithdrawalIn(current, from);
  const flipped = findOneOrThrow(
    await txn
      .update(walletTransaction)
      .set({
        status: 'processing',
        reviewedBy: adminId,
        reviewedAt: new Date(),
        ...(reviewReason !== undefined ? { reviewReason } : {}),
        ...(autoApprovalPivotAmount !== undefined ? { autoApprovalPivotAmount } : {}),
      })
      .where(eq(walletTransaction.id, withdrawalId))
      .returning(),
    new WithdrawalNotFoundError(withdrawalId),
  );
  return { queued: current, flipped };
}

export async function revertFlipIfBlocked(
  deps: WalletDeps,
  userId: User['id'],
  queued: WalletTransaction,
) {
  const blocked = await approvalBlock(deps, userId, queued).catch((err: unknown) => {
    walletLogger.error(
      { err, transactionId: queued.id },
      'withdrawal control check failed after flip',
    );
    return {
      reason: 'control_check_failed' as const,
      error: err instanceof Error ? err : new Error(String(err)),
    };
  });
  if (!blocked) {
    return null;
  }
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  await deps.drizzle.db.transaction((txn) =>
    restoreQueued(deps, txn, queued, { userId, playerId, reason: blocked.reason }),
  );
  return blocked;
}
