import { eq, and } from 'drizzle-orm';
import type { User, ClientMeta, Player } from '@openora/core/contracts';
import { findOneOrThrow, type DrizzleTx } from '@openora/core/server';
import type { ManualAdjustmentDirection, TransactionResult } from '../../contract/index.js';
import { type WalletTransaction, wallet, walletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { PlayerNotFoundError } from '../shared/shared.errors.js';
import {
  ManualAdjustmentSelfApprovalError,
  ManualAdjustmentNotPendingError,
} from './adjustment.errors.js';
import { applyManualAdjustmentBalance } from './apply-manual-adjustment-balance.js';
import { lockManualAdjustment, heldRequester } from './lock-manual-adjustment.js';
import { manualAdjustmentDirection } from './manual-adjustment-direction.js';
import { recordAppliedManualAdjustment } from './record-applied-manual-adjustment.js';

export async function approveManualAdjustment(
  deps: WalletDeps,
  {
    adminId,
    transactionId,
    ip,
    userAgent,
  }: {
    adminId: User['id'];
    transactionId: WalletTransaction['id'];
  } & ClientMeta,
): Promise<TransactionResult> {
  return deps.drizzle.db.transaction(async (txn) => {
    const { held, userId } = await lockManualAdjustment(txn, transactionId);
    if (
      held.status === 'completed' &&
      held.reviewedBy === adminId &&
      held.requestedBy !== null &&
      held.requestedBy !== adminId
    ) {
      return { transactionId: held.id, status: held.status };
    }
    const requestedBy = heldRequester(held);
    if (requestedBy === adminId) {
      throw new ManualAdjustmentSelfApprovalError();
    }
    const direction = manualAdjustmentDirection(held);
    const playerId = await deps.identityReader.getPlayerIdByUserId(userId, txn);
    if (!playerId) {
      throw new PlayerNotFoundError(userId);
    }
    await txn.select().from(wallet).where(eq(wallet.id, held.walletId)).for('update');

    const balance = await applyManualAdjustmentBalance(txn, { ...held, direction });
    const row = findOneOrThrow(
      await txn
        .update(walletTransaction)
        .set({
          status: 'completed',
          reviewedBy: adminId,
          reviewedAt: new Date(),
          balanceAfter: balance.amount,
        })
        .where(and(eq(walletTransaction.id, held.id), eq(walletTransaction.status, 'pending')))
        .returning(),
      new ManualAdjustmentNotPendingError(),
    );
    await announceApproval(deps, txn, {
      row,
      direction,
      requestedBy,
      adminId,
      userId,
      playerId,
      ip,
      userAgent,
    });
    await recordAppliedManualAdjustment(deps, txn, {
      row,
      amount: row.amount,
      currency: row.currency,
      balance: balance.amount,
      direction,
      actorId: adminId,
      userId,
      playerId,
      reason: row.reviewReason ?? '',
      ip,
      userAgent,
    });
    return { transactionId: row.id, status: row.status };
  });
}

async function announceApproval(
  deps: Pick<WalletDeps, 'audit' | 'events'>,
  txn: DrizzleTx,
  {
    row,
    direction,
    requestedBy,
    adminId,
    userId,
    playerId,
    ip,
    userAgent,
  }: {
    row: WalletTransaction;
    direction: ManualAdjustmentDirection;
    requestedBy: User['id'];
    adminId: User['id'];
    userId: User['id'];
    playerId: Player['id'];
  } & ClientMeta,
): Promise<void> {
  await deps.audit.recordInTransaction(txn, {
    actorId: adminId,
    actorType: 'admin',
    action: 'wallet.manual_adjustment.approved',
    resourceType: 'player',
    resourceId: playerId,
    before: { status: 'pending' },
    after: {
      status: 'completed',
      transactionId: row.id,
      direction,
      amount: row.amount,
      currency: row.currency,
      requestedBy: row.requestedBy,
    },
    ip,
    userAgent,
  });
  await deps.events.emitInTransaction(txn, 'wallet.manual_adjustment.approved', {
    userId,
    playerId,
    adminId,
    requestedBy,
    amount: row.amount,
    currency: row.currency,
    transactionId: row.id,
    direction,
    ip,
    userAgent,
  });
}
