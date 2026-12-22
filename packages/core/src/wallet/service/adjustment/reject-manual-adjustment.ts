import { and, eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { ManualAdjustmentNotPendingError } from './adjustment.errors.js';
import { lockManualAdjustment, heldRequester } from './lock-manual-adjustment.js';
import { manualAdjustmentDirection } from './manual-adjustment-direction.js';

export async function rejectManualAdjustment(
  deps: WalletDeps,
  {
    adminId,
    transactionId,
    reason,
    ip,
    userAgent,
  }: {
    adminId: User['id'];
    transactionId: WalletTransaction['id'];
    reason: string;
  } & ClientMeta,
): Promise<TransactionResult> {
  return deps.drizzle.db.transaction(async (txn) => {
    const { held, userId } = await lockManualAdjustment(txn, transactionId);
    if (held.status === 'rejected' && held.reviewedBy === adminId) {
      return { transactionId: held.id, status: held.status };
    }
    const requestedBy = heldRequester(held);
    const direction = manualAdjustmentDirection(held);
    const playerId = await deps.identityReader.getPlayerIdByUserId(userId, txn);
    const row = findOneOrThrow(
      await txn
        .update(walletTransaction)
        .set({
          status: 'rejected',
          reviewedBy: adminId,
          reviewedAt: new Date(),
          reviewReason: reason,
        })
        .where(and(eq(walletTransaction.id, held.id), eq(walletTransaction.status, 'pending')))
        .returning(),
      new ManualAdjustmentNotPendingError(),
    );
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.manual_adjustment.rejected',
      resourceType: 'player',
      resourceId: playerId,
      before: { status: 'pending', reason: held.reviewReason },
      after: {
        status: 'rejected',
        transactionId: row.id,
        direction,
        amount: row.amount,
        currency: row.currency,
        requestedBy: row.requestedBy,
        reason,
      },
      ip,
      userAgent,
    });
    await deps.events.emitInTransaction(txn, 'wallet.manual_adjustment.rejected', {
      userId,
      playerId,
      adminId,
      requestedBy,
      amount: row.amount,
      currency: row.currency,
      transactionId: row.id,
      direction,
      reason,
      ip,
      userAgent,
    });
    return { transactionId: row.id, status: row.status };
  });
}
