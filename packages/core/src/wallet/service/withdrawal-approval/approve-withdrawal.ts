import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { type TransactionResult, QUEUED_WITHDRAWAL_STATUSES } from '../../contract/index.js';
import { type WalletTransaction, wallet, walletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { isWithdrawalHeld, isWithdrawalHeldLocked } from '../withdrawal/is-withdrawal-held.js';
import { WithdrawalNotFoundError, WithdrawalHeldError } from '../withdrawal/withdrawal.errors.js';
import { approvalBlock } from './approval-block.js';
import { flipToProcessing, revertFlipIfBlocked } from './flip-to-processing.js';
import { settleApproved } from './settle-approved.js';

async function withdrawalOwner(deps: WalletDeps, withdrawalId: WalletTransaction['id']) {
  const [row] = await deps.drizzle.db
    .select({
      userId: wallet.userId,
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(eq(walletTransaction.id, withdrawalId));
  if (!row) {
    throw new WithdrawalNotFoundError(withdrawalId);
  }
  return row;
}

export async function approveWithdrawal(
  deps: WalletDeps,
  adminId: User['id'],
  withdrawalId: WalletTransaction['id'],
  meta?: ClientMeta,
): Promise<TransactionResult> {
  const owner = await withdrawalOwner(deps, withdrawalId);
  const ownerId = owner.userId;
  const blocked = await approvalBlock(deps, ownerId, owner);
  if (blocked) {
    throw blocked.error;
  }
  if (await isWithdrawalHeld(deps, deps.drizzle.db, ownerId)) {
    throw new WithdrawalHeldError();
  }
  const { queued, flipped } = await deps.drizzle.db.transaction(async (txn) => {
    if (await isWithdrawalHeldLocked(deps, txn, ownerId)) {
      throw new WithdrawalHeldError();
    }
    const decided = await flipToProcessing({
      txn,
      withdrawalId,
      adminId,
      from: QUEUED_WITHDRAWAL_STATUSES,
      reviewReason: null,
    });
    await deps.events.emitInTransaction(txn, 'wallet.withdrawal.approved', {
      userId: ownerId,
      playerId: await deps.identityReader.getPlayerIdByUserId(ownerId, txn),
      amount: decided.flipped.amount,
      currency: decided.flipped.currency,
      transactionId: decided.flipped.id,
      adminId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return decided;
  });
  const blockedAfterFlip = await revertFlipIfBlocked(deps, ownerId, queued);
  if (blockedAfterFlip) {
    throw blockedAfterFlip.error;
  }
  return settleApproved(deps, flipped, queued, adminId);
}
