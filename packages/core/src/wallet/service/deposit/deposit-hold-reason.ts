import type { User } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import type { WalletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';

export const depositSlotKey = (userId: User['id']) => `wallet-deposit:${userId}`;

export const heldReason = (deposit: Pick<WalletTransaction, 'status' | 'reviewReason'>) =>
  deposit.status === 'on_hold' ? (deposit.reviewReason ?? 'held for review') : null;

export async function depositHoldReason(
  deps: WalletDeps,
  txn: DrizzleTx,
  userId: User['id'],
  deposit: { amount: string; currency: string },
): Promise<string | null> {
  const policy = deps.depositHold;
  if (!policy) {
    return null;
  }
  return withAdvisoryXactLock(txn, depositSlotKey(userId), () =>
    policy.holdReason(txn, { userId, amount: deposit.amount, currency: deposit.currency }),
  );
}
