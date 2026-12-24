import type { User } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import type { WalletDeps } from '../shared/deps.js';

export const depositSlotKey = (userId: User['id']) => `wallet-deposit:${userId}`;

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
