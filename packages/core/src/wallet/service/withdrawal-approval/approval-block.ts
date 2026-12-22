import type { User, WithdrawalRequeueReason } from '@openora/core/contracts';
import type { WalletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { isWithdrawalLocked } from '../withdrawal/is-withdrawal-locked.js';
import { kycBlocksWithdrawal } from '../withdrawal/kyc-blocks-withdrawal.js';
import {
  WithdrawalLockedError,
  WithdrawalPinLockedError,
  KycRequiredError,
} from '../withdrawal/withdrawal.errors.js';

export async function approvalBlock(
  deps: WalletDeps,
  userId: User['id'],
  { amount, currency }: Pick<WalletTransaction, 'amount' | 'currency'>,
): Promise<{ reason: WithdrawalRequeueReason; error: Error } | null> {
  if (await isWithdrawalLocked(deps, userId)) {
    return { reason: 'withdrawal_lock', error: new WithdrawalLockedError() };
  }
  const pinLockedUntil = await deps.withdrawalSecurity.pinLockedUntil(userId);
  if (pinLockedUntil) {
    return {
      reason: 'withdrawal_pin_locked',
      error: new WithdrawalPinLockedError(pinLockedUntil),
    };
  }
  if (await kycBlocksWithdrawal(deps, userId, amount, currency)) {
    return { reason: 'kyc_required', error: new KycRequiredError() };
  }
  return null;
}
