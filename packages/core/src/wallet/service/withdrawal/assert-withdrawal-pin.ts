import type { User, ClientMeta } from '@openora/core/contracts';
import type { WalletDeps } from '../shared/deps.js';
import {
  WithdrawalPinRequiredError,
  WithdrawalPinIncorrectError,
  WithdrawalPinLockedError,
} from './withdrawal.errors.js';

export async function assertWithdrawalPin(
  deps: WalletDeps,
  userId: User['id'],
  pin: string | undefined,
  meta: Partial<ClientMeta>,
) {
  const verdict = await deps.withdrawalSecurity.verifyPin({ userId, pin, meta });
  switch (verdict.status) {
    case 'missing':
      throw new WithdrawalPinRequiredError();
    case 'incorrect':
      throw new WithdrawalPinIncorrectError(verdict.attemptsLeft);
    case 'locked':
      throw new WithdrawalPinLockedError(verdict.lockedUntil);
    default:
      return;
  }
}
