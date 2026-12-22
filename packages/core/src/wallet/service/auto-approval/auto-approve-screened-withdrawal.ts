import { eq, and } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { TransactionResult } from '../../contract/index.js';
import {
  type WalletTransaction,
  walletTransaction,
  wallet,
  type Wallet,
} from '../../schema/index.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { withdrawalAuditSubject } from '../withdrawal/withdrawal-audit-subject.js';
import { maybeAutoApprove } from './maybe-auto-approve.js';

const SCREENER_HOLD_REASON = 'withdrawal screener asked for a review';

export async function autoApproveScreenedWithdrawal(
  deps: WalletDeps,
  {
    userId,
    transactionId,
    reviewRequired,
    screenerReviewRequired,
  }: {
    userId: User['id'];
    transactionId: WalletTransaction['id'];
    reviewRequired?: boolean;
    screenerReviewRequired?: boolean;
  },
): Promise<TransactionResult | undefined> {
  const [row] = await deps.drizzle.db
    .select({
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
      walletId: walletTransaction.walletId,
      rail: walletTransaction.rail,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(walletTransaction.id, transactionId),
        eq(walletTransaction.type, 'withdrawal'),
        eq(walletTransaction.status, 'pending'),
        eq(wallet.userId, userId),
      ),
    );
  if (!row?.rail) {
    if (screenerReviewRequired === true) {
      warnScreenerHoldUnapplied(userId, transactionId);
    }
    return undefined;
  }
  if (screenerReviewRequired === true) {
    await holdScreenedWithdrawal(deps, userId, transactionId, row.walletId);
    return undefined;
  }
  if (screenerReviewRequired === undefined) {
    walletLogger.info(
      { userId, transactionId, gate: 'screener_unknown' },
      'auto-withdrawal skipped',
    );
    return undefined;
  }
  return maybeAutoApprove(deps, { userId, transactionId, reviewRequired, ...row, rail: row.rail });
}

async function holdScreenedWithdrawal(
  deps: WalletDeps,
  userId: User['id'],
  transactionId: WalletTransaction['id'],
  walletId: Wallet['id'],
) {
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  await deps.drizzle.db.transaction(async (txn) => {
    const [held] = await txn
      .update(walletTransaction)
      .set({
        status: 'on_hold',
        reviewedBy: null,
        reviewedAt: new Date(),
        reviewReason: SCREENER_HOLD_REASON,
      })
      .where(
        and(
          eq(walletTransaction.id, transactionId),
          eq(walletTransaction.walletId, walletId),
          eq(walletTransaction.type, 'withdrawal'),
          eq(walletTransaction.status, 'pending'),
        ),
      )
      .returning({ id: walletTransaction.id });
    if (!held) {
      warnScreenerHoldUnapplied(userId, transactionId);
      return;
    }
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: 'wallet.withdrawal.held',
      ...withdrawalAuditSubject(playerId, transactionId),
      before: { status: 'pending' },
      after: { userId, transactionId, status: 'on_hold', reason: SCREENER_HOLD_REASON },
    });
  });
}

function warnScreenerHoldUnapplied(userId: User['id'], transactionId: WalletTransaction['id']) {
  walletLogger.warn(
    { userId, transactionId },
    'withdrawal screener asked for a review of a withdrawal no longer pending',
  );
}
