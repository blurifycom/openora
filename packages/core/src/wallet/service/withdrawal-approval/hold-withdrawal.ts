import { eq } from 'drizzle-orm';
import type { User, ActionExecutionContext } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { type WalletTransaction, walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { playerWithdrawal } from '../withdrawal/get-player-withdrawal-status.js';
import { withdrawalAuditSubject } from '../withdrawal/withdrawal-audit-subject.js';
import {
  WithdrawalNotFoundError,
  WithdrawalNotPendingError,
} from '../withdrawal/withdrawal.errors.js';

export async function holdWithdrawal(
  deps: WalletDeps,
  {
    adminId,
    userId,
    withdrawalId,
    reason,
    proposalId,
  }: {
    adminId: User['id'];
    userId: User['id'];
    withdrawalId: WalletTransaction['id'];
    reason: string;
    proposalId: ActionExecutionContext['proposalId'];
  },
) {
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  return deps.drizzle.db.transaction(async (txn) => {
    const current = findOneOrThrow(
      await txn
        .select({ status: walletTransaction.status })
        .from(walletTransaction)
        .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
        .where(playerWithdrawal(userId, withdrawalId))
        .for('update', { of: walletTransaction }),
      new WithdrawalNotFoundError(withdrawalId),
    );
    if (current.status === 'on_hold') {
      return { changed: false };
    }
    if (current.status !== 'pending') {
      throw new WithdrawalNotPendingError();
    }
    await txn
      .update(walletTransaction)
      .set({
        status: 'on_hold',
        reviewedBy: adminId,
        reviewedAt: new Date(),
        reviewReason: reason,
      })
      .where(eq(walletTransaction.id, withdrawalId));
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.withdrawal.held',
      ...withdrawalAuditSubject(playerId, withdrawalId),
      before: { status: 'pending' },
      after: { userId, transactionId: withdrawalId, status: 'on_hold', reason, proposalId },
    });
    return { changed: true };
  });
}
