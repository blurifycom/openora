import type { PlayEligibilityState } from '@openora/core/contracts';
import type { CashClaimBlocker } from './shared.types.js';

const CLAIM_BLOCKED_STATUSES = ['suspended', 'closed'] as const;

export function claimBlockerOf(
  state: PlayEligibilityState | null,
  now = new Date(),
): CashClaimBlocker | null {
  const rgBlocked =
    state?.rgBlocked === true && (state.rgBlockedUntil === null || state.rgBlockedUntil > now);
  if (!state || rgBlocked || state.status === null || state.status === 'self_excluded') {
    return 'restricted';
  }
  if ((CLAIM_BLOCKED_STATUSES as readonly string[]).includes(state.status)) {
    return 'account_blocked';
  }
  return null;
}
