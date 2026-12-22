import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { CashCreditAnnouncer, CashCredit } from './shared.types.js';

export async function announceCashCredits(
  tx: DrizzleTx,
  { events, identity }: CashCreditAnnouncer,
  userId: Uuid,
  credits: readonly Omit<CashCredit, 'userId'>[],
): Promise<void> {
  if (credits.every((credit) => !credit.transactionId)) {
    return;
  }
  const playerId = await identity.getPlayerIdByUserId(userId, tx);
  for (const { amount, currency, transactionId } of credits) {
    if (!transactionId) {
      continue;
    }
    await events.emitInTransaction(tx, 'wallet.balance.changed', {
      userId,
      playerId,
      amount,
      currency,
      transactionId,
      type: 'cashback',
      direction: 'credit',
    });
  }
}
