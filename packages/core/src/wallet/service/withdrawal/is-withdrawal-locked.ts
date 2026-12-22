import { type User, WITHDRAWAL_LOCK_TAG } from '@openora/core/contracts';
import type { WalletDeps } from '../shared/deps.js';
import { WithdrawalLockedError } from './withdrawal.errors.js';

export async function assertWithdrawalsNotLocked(deps: WalletDeps, userId: User['id']) {
  if (await isWithdrawalLocked(deps, userId)) {
    throw new WithdrawalLockedError();
  }
}

export async function isWithdrawalLocked(deps: WalletDeps, userId: User['id']): Promise<boolean> {
  return (await withdrawalLockedUserIds(deps, [userId])).has(userId);
}

export async function withdrawalLockedUserIds(
  deps: WalletDeps,
  userIds: readonly User['id'][],
): Promise<Set<string>> {
  if (userIds.length === 0) {
    return new Set();
  }
  const byUser = await deps.riskTags.getActiveTagKeys(userIds);
  return new Set(
    [...byUser].filter(([, keys]) => keys.includes(WITHDRAWAL_LOCK_TAG)).map(([id]) => id),
  );
}
