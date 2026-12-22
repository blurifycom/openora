import type {
  LedgerPlayEligibilityPort,
  PlayEligibilityState,
  RgExclusionReader,
  Uuid,
} from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';

const AUTO_PAYOUT_CHECK_CONCURRENCY = 10;

type AutoPayoutDeps = {
  eligibility: LedgerPlayEligibilityPort | undefined;
  exclusions: RgExclusionReader | undefined;
};

const isClosedOrExcluded = (state: PlayEligibilityState) =>
  state.status === 'closed' || state.status === 'self_excluded';

export async function filterDueForAutoPayout(
  { eligibility, exclusions }: AutoPayoutDeps,
  userIds: readonly Uuid[],
): Promise<Uuid[]> {
  const states = (await eligibility?.statesOf(userIds)) ?? new Map<Uuid, PlayEligibilityState>();
  const due = await mapConcurrent(userIds, AUTO_PAYOUT_CHECK_CONCURRENCY, async (userId) => {
    const state = states.get(userId);
    if (!state) {
      return false;
    }
    if (isClosedOrExcluded(state)) {
      return true;
    }
    return (
      state.rgBlocked && (await exclusions?.getExclusionState(userId))?.isSelfExcluded === true
    );
  });
  return userIds.filter((_, index) => due[index]);
}
