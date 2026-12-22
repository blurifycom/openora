import { eq, and, isNull, lt, sql } from 'drizzle-orm';
import type { User, Player, WithdrawalRequeueReason } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type WalletTransaction, walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { withdrawalAuditSubject } from '../withdrawal/withdrawal-audit-subject.js';

export async function requeueNeverDispatched(
  deps: WalletDeps,
  transactionId: WalletTransaction['id'],
  approvedBefore: Date,
): Promise<boolean> {
  return deps.drizzle.db.transaction(async (txn) => {
    const [stranded] = await txn
      .select({ tx: walletTransaction, userId: wallet.userId })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(
        and(
          eq(walletTransaction.id, transactionId),
          eq(walletTransaction.type, 'withdrawal'),
          eq(walletTransaction.status, 'processing'),
          isNull(walletTransaction.providerName),
          lt(
            sql`coalesce(${walletTransaction.reviewedAt}, ${walletTransaction.createdAt})`,
            approvedBefore,
          ),
        ),
      )
      .for('update', { of: walletTransaction });
    if (!stranded) {
      return false;
    }
    const { tx, userId } = stranded;
    const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
    return restoreQueued(
      deps,
      txn,
      {
        ...tx,
        status: 'pending',
        reviewedBy: null,
        reviewedAt: null,
        reviewReason: null,
        autoApprovalPivotAmount: null,
      },
      { userId, playerId, reason: 'never_dispatched' },
    );
  });
}

export async function restoreQueued(
  deps: WalletDeps,
  txn: DrizzleTx,
  queued: WalletTransaction,
  {
    userId,
    playerId,
    reason,
  }: { userId: User['id']; playerId: Player['id'] | null; reason: WithdrawalRequeueReason },
): Promise<boolean> {
  const [restored] = await txn
    .update(walletTransaction)
    .set({
      status: queued.status,
      reviewedBy: queued.reviewedBy,
      reviewedAt: queued.reviewedAt,
      reviewReason: queued.reviewReason,
      autoApprovalPivotAmount: queued.autoApprovalPivotAmount,
    })
    .where(
      and(
        eq(walletTransaction.id, queued.id),
        eq(walletTransaction.status, 'processing'),
        isNull(walletTransaction.providerName),
      ),
    )
    .returning({ id: walletTransaction.id });
  if (!restored) {
    return false;
  }
  await deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'wallet.withdrawal.requeued',
    ...withdrawalAuditSubject(playerId, queued.id),
    before: { status: 'processing' },
    after: { userId, transactionId: queued.id, status: queued.status, reason },
  });
  await deps.events.emitInTransaction(txn, 'wallet.withdrawal.requeued', {
    userId,
    playerId,
    amount: queued.amount,
    currency: queued.currency,
    transactionId: queued.id,
    reason,
  });
  return true;
}
