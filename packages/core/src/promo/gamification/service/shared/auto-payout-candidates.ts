import type {
  LedgerPlayEligibilityPort,
  Uuid,
  PlayEligibilityState,
} from '@openora/core/contracts';

export async function autoPayoutCandidates(
  ledger: LedgerPlayEligibilityPort | undefined,
  userIds: readonly Uuid[],
): Promise<{ userId: Uuid; status: string | null }[]> {
  const states = (await ledger?.statesOf(userIds)) ?? new Map<Uuid, PlayEligibilityState>();
  return userIds.flatMap((userId) => {
    const state = states.get(userId);
    return state &&
      (state.rgBlocked || state.status === 'closed' || state.status === 'self_excluded')
      ? [{ userId, status: state.status }]
      : [];
  });
}
