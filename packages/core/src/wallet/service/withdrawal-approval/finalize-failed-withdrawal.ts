import { and, eq } from 'drizzle-orm';
import type { User, Player, ProviderWithdrawalFailure } from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { creditWalletBalance } from '../shared/credit-wallet-balance.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { lockWallet } from '../shared/lock-wallet.js';
import { recordedFailureReason, recordedVendorStatus } from '../shared/recorded-failure-reason.js';
import { withdrawalAuditSubject } from '../withdrawal/withdrawal-audit-subject.js';

export async function recordHoldRefund(
  txn: DrizzleTx,
  debit: Pick<WalletTransaction, 'id' | 'walletId' | 'currency' | 'amount'>,
): Promise<void> {
  const { walletId, currency, amount } = debit;
  const balance = findOneOrThrow(
    await creditWalletBalance(txn, walletId, currency, amount),
    new Error('Wallet credit returned no balance'),
  );
  await txn.insert(walletTransaction).values({
    walletId,
    type: 'hold_refund',
    status: 'completed',
    direction: 'credit',
    amount,
    currency,
    balanceAfter: balance.amount,
    reversedTransactionId: debit.id,
  });
}

export async function finalizeFailedWithdrawal(
  deps: WalletDeps,
  {
    tx,
    adminId,
    userId,
    playerId,
    failure,
  }: {
    tx: WalletTransaction;
    adminId: User['id'] | null;
    userId: User['id'];
    playerId: Player['id'] | null;
    failure: ProviderWithdrawalFailure;
  },
): Promise<void> {
  const { amount } = tx;
  const reason = recordedFailureReason(failure);
  const vendorStatus = recordedVendorStatus(failure);
  const failed = await deps.drizzle.db.transaction(async (txn) => {
    await lockWallet(txn, tx.walletId);
    const updated = await txn
      .update(walletTransaction)
      .set({ status: 'failed' })
      .where(and(eq(walletTransaction.id, tx.id), eq(walletTransaction.status, 'processing')))
      .returning({ id: walletTransaction.id });
    if (updated.length === 0) {
      return false;
    }
    await recordHoldRefund(txn, tx);
    await deps.audit.recordInTransaction(txn, {
      actorType: adminId ? 'admin' : 'system',
      actorId: adminId,
      action: 'wallet.withdrawal.failed',
      ...withdrawalAuditSubject(playerId, tx.id),
      after: {
        userId,
        transactionId: tx.id,
        amount,
        currency: tx.currency,
        reason,
        vendorStatus,
      },
    });
    await deps.events.emitInTransaction(txn, 'wallet.withdrawal.failed', {
      userId,
      playerId,
      amount,
      currency: tx.currency,
      transactionId: tx.id,
      adminId,
      reason,
    });
    return true;
  });
  if (failed) {
    walletLogger.warn(
      { transactionId: tx.id, reasonCode: reason?.code ?? null, vendorStatus },
      'withdrawal failed at the payment provider, funds returned',
    );
  }
}
