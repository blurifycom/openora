import { type User, resolveExchangeRatePivot } from '@openora/core/contracts';
import type { WithdrawalAvailability } from '../../contract/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { isWithdrawalLocked } from './is-withdrawal-locked.js';
import { kycBlocksWithdrawal } from './kyc-blocks-withdrawal.js';

export async function getWithdrawalAvailability(
  deps: WalletDeps,
  userId: User['id'],
): Promise<WithdrawalAvailability> {
  if (await isWithdrawalLocked(deps, userId)) {
    return { status: 'locked' };
  }
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig?.exchangeRate);
  return {
    status: (await kycBlocksWithdrawal(deps, userId, '0', pivotCurrency))
      ? 'verification_required'
      : 'open',
  };
}
