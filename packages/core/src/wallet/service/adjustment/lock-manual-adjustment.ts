import { eq, and, inArray } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { type WalletTransaction, walletTransaction, wallet } from '../../schema/index.js';
import {
  ManualAdjustmentNotFoundError,
  ManualAdjustmentNotPendingError,
  ManualAdjustmentRequesterMissingError,
} from './adjustment.errors.js';
import { MANUAL_ADJUSTMENT_TYPE_VALUES } from './manual-adjustment-direction.js';

export async function lockManualAdjustment(txn: DrizzleTx, transactionId: WalletTransaction['id']) {
  const [found] = await txn
    .select({ held: walletTransaction, userId: wallet.userId })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(walletTransaction.id, transactionId),
        inArray(walletTransaction.type, MANUAL_ADJUSTMENT_TYPE_VALUES),
      ),
    )
    .for('update', { of: walletTransaction });
  if (!found) {
    throw new ManualAdjustmentNotFoundError(transactionId);
  }
  return { held: found.held, userId: found.userId };
}

export function heldRequester(held: WalletTransaction): string {
  if (held.status !== 'pending') {
    throw new ManualAdjustmentNotPendingError();
  }
  if (held.requestedBy === null) {
    throw new ManualAdjustmentRequesterMissingError();
  }
  return held.requestedBy;
}
