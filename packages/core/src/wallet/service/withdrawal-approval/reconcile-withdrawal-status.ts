import { and, eq } from 'drizzle-orm';
import { type PaymentWebhookEvent, DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import { walletTransaction } from '../../schema/index.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { userIdForWallet } from '../shared/user-id-for-wallet.js';
import { finalizeFailedWithdrawal } from './finalize-failed-withdrawal.js';

export async function reconcileWithdrawalStatus(
  deps: WalletDeps,
  event: Extract<PaymentWebhookEvent, { kind: 'withdrawal' }>,
  providerName: string = DEFAULT_PAYMENT_PROVIDER,
): Promise<void> {
  const { externalId, status, txHash } = event;
  const [tx] = await deps.drizzle.db
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.providerName, providerName),
        eq(walletTransaction.providerRefId, externalId),
      ),
    );
  if (!tx || tx.type !== 'withdrawal') {
    walletLogger.warn(
      { externalId, providerName },
      'payment webhook: no matching withdrawal for providerRefId',
    );
    return;
  }
  if (tx.status !== 'processing') {
    return;
  }

  const userId = await userIdForWallet(deps, tx.walletId);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);

  if (status === 'completed') {
    await deps.drizzle.db.transaction(async (txn) => {
      const updated = await txn
        .update(walletTransaction)
        .set({ status: 'completed', txHash: txHash ?? tx.txHash })
        .where(and(eq(walletTransaction.id, tx.id), eq(walletTransaction.status, 'processing')))
        .returning({ id: walletTransaction.id });
      if (updated.length === 0) {
        return;
      }
      await deps.events.emitInTransaction(txn, 'wallet.withdrawal.completed', {
        userId,
        playerId,
        amount: tx.amount,
        currency: tx.currency,
        transactionId: tx.id,
      });
    });
    return;
  }

  if (status === 'failed') {
    await finalizeFailedWithdrawal(deps, {
      tx,
      adminId: null,
      userId,
      playerId,
      failure: event,
    });
  }
}
