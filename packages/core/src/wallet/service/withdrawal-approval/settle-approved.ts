import { and, eq, isNull } from 'drizzle-orm';
import {
  type User,
  type Player,
  type PaymentAdapter,
  PaymentRejectedError,
} from '@openora/core/contracts';
import { moneySubtract } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { paymentAdapterFor } from '../shared/payment-adapter-for.js';
import { userIdForWallet } from '../shared/user-id-for-wallet.js';
import { isWithdrawalHeldLocked } from '../withdrawal/is-withdrawal-held.js';
import { withdrawalAuditSubject } from '../withdrawal/withdrawal-audit-subject.js';
import { WithdrawalHeldError } from '../withdrawal/withdrawal.errors.js';
import { finalizeFailedWithdrawal } from './finalize-failed-withdrawal.js';
import { restoreQueued } from './restore-queued.js';

export function payoutAmount(tx: Pick<WalletTransaction, 'amount' | 'fee'>): string {
  return tx.fee === null ? tx.amount : moneySubtract(tx.amount, tx.fee);
}

type SettlingWithdrawal = {
  tx: WalletTransaction;
  userId: User['id'];
  playerId: Player['id'] | null;
  providerName: string;
};

export async function settleApproved(
  deps: WalletDeps,
  tx: WalletTransaction,
  queued: WalletTransaction,
  adminId: User['id'] | null,
): Promise<TransactionResult> {
  const userId = await userIdForWallet(deps, tx.walletId);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);

  const { providerName, adapter } = await paymentAdapterFor(deps, tx.currency, tx.network);
  const settling = { tx, userId, playerId, providerName };
  const dispatch = await claimDispatch(deps, queued, settling);
  if (dispatch === 'held') {
    throw new WithdrawalHeldError();
  }
  if (dispatch === 'gone') {
    walletLogger.warn(
      { transactionId: tx.id },
      'withdrawal left processing before dispatch, not paid',
    );
    return withdrawalResult(deps, tx.id);
  }

  const sent = await sendPayout(deps, adapter, { ...settling, adminId });
  if (!sent) {
    return { transactionId: tx.id, status: 'processing' };
  }
  const { result } = sent;

  if (result.status === 'failed') {
    await finalizeFailedWithdrawal(deps, { tx, adminId, userId, playerId, failure: result });
    return { transactionId: tx.id, status: 'failed' };
  }

  if (result.status !== 'completed') {
    await deps.drizzle.db
      .update(walletTransaction)
      .set({
        providerName,
        providerRefId: result.externalId,
      })
      .where(eq(walletTransaction.id, tx.id));
    return { transactionId: tx.id, status: 'processing' };
  }

  if (!(await completeWithdrawal(deps, settling, result.externalId))) {
    return withdrawalResult(deps, tx.id);
  }

  return { transactionId: tx.id, status: 'completed' };
}

function claimDispatch(
  deps: WalletDeps,
  queued: WalletTransaction,
  { tx, userId, playerId, providerName }: SettlingWithdrawal,
) {
  return deps.drizzle.db.transaction(async (txn) => {
    if (await isWithdrawalHeldLocked(deps, txn, userId)) {
      await restoreQueued(deps, txn, queued, { userId, playerId, reason: 'withdrawal_hold' });
      return 'held' as const;
    }
    const stamped = await txn
      .update(walletTransaction)
      .set({ providerName })
      .where(
        and(
          eq(walletTransaction.id, tx.id),
          eq(walletTransaction.status, 'processing'),
          isNull(walletTransaction.providerName),
        ),
      )
      .returning({ id: walletTransaction.id });
    return stamped.length > 0 ? ('stamped' as const) : ('gone' as const);
  });
}

async function sendPayout(
  deps: WalletDeps,
  adapter: PaymentAdapter,
  {
    tx,
    adminId,
    userId,
    playerId,
    providerName,
  }: SettlingWithdrawal & { adminId: User['id'] | null },
) {
  try {
    const result = await adapter.processWithdrawal(payoutAmount(tx), tx.currency, {
      transactionId: tx.id,
      userId,
      rail: tx.rail,
      adminId,
      destinationAddress: tx.destinationAddress,
      destinationTag: tx.destinationTag,
      ...(tx.destinationWalletId ? { destinationWalletId: tx.destinationWalletId } : {}),
      network: tx.network,
    });
    return { result };
  } catch (err) {
    if (err instanceof PaymentRejectedError) {
      await finalizeFailedWithdrawal(deps, {
        tx,
        adminId,
        userId,
        playerId,
        failure: err.failure,
      });
      throw err;
    }
    walletLogger.error(
      { err, transactionId: tx.id, providerName },
      'withdrawal outcome unknown - held in processing for reconciliation',
    );
    await recordUnknownOutcome(deps, { tx, adminId, userId, playerId, providerName });
    return null;
  }
}

async function recordUnknownOutcome(
  deps: Pick<WalletDeps, 'audit'>,
  {
    tx,
    adminId,
    userId,
    playerId,
    providerName,
  }: SettlingWithdrawal & { adminId: User['id'] | null },
) {
  try {
    await deps.audit.record({
      actorType: adminId ? 'admin' : 'system',
      actorId: adminId,
      action: 'wallet.withdrawal.outcome_unknown',
      ...withdrawalAuditSubject(playerId, tx.id),
      after: {
        userId,
        transactionId: tx.id,
        amount: tx.amount,
        currency: tx.currency,
        providerName,
      },
    });
  } catch (auditErr) {
    walletLogger.error(
      { err: auditErr, transactionId: tx.id },
      'outcome_unknown audit write failed',
    );
  }
}

function completeWithdrawal(
  deps: Pick<WalletDeps, 'drizzle' | 'events'>,
  { tx, userId, playerId, providerName }: SettlingWithdrawal,
  externalId: NonNullable<WalletTransaction['providerRefId']>,
) {
  return deps.drizzle.db.transaction(async (txn) => {
    const updated = await txn
      .update(walletTransaction)
      .set({
        status: 'completed',
        providerName,
        providerRefId: externalId,
      })
      .where(and(eq(walletTransaction.id, tx.id), eq(walletTransaction.status, 'processing')))
      .returning({ id: walletTransaction.id });
    if (updated.length === 0) {
      return false;
    }
    await deps.events.emitInTransaction(txn, 'wallet.withdrawal.completed', {
      userId,
      playerId,
      amount: tx.amount,
      currency: tx.currency,
      transactionId: tx.id,
    });
    return true;
  });
}

async function withdrawalResult(
  deps: WalletDeps,
  id: WalletTransaction['id'],
): Promise<TransactionResult> {
  const [current] = await deps.drizzle.db
    .select({ status: walletTransaction.status })
    .from(walletTransaction)
    .where(eq(walletTransaction.id, id));
  return { transactionId: id, status: current?.status ?? 'processing' };
}
