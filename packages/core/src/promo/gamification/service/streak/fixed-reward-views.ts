import type {
  StreakFixedRewardState,
  StreakFixedReward,
  PlayerStreakFixedReward,
} from '../../contract/index.js';
import type { StreakGrantView } from './streak.types.js';

const SETTLED_STATES: Partial<
  Record<NonNullable<StreakGrantView['outcome']>, StreakFixedRewardState>
> = { granted: 'claimed', expired: 'expired', restricted: 'expired' };

export const isUnlocked = (grant: StreakGrantView | undefined): grant is StreakGrantView =>
  grant !== undefined && grant.outcome !== 'reversed';

function stateOf(grant: StreakGrantView, now: Date): StreakFixedRewardState {
  if (grant.settledAt === null) {
    return grant.expiresAt !== null && grant.expiresAt > now ? 'claimable' : 'expired';
  }
  return (grant.outcome && SETTLED_STATES[grant.outcome]) || 'expired';
}

function capturedTerms(grant: StreakGrantView, configured: StreakFixedReward | undefined) {
  if (
    grant.amount !== null &&
    grant.rolloverMultiplier !== null &&
    grant.claimExpiryDays !== null
  ) {
    return {
      day: grant.day,
      amount: grant.amount,
      rolloverMultiplier: grant.rolloverMultiplier,
      claimExpiryDays: grant.claimExpiryDays,
      maxBet: grant.maxBet,
    };
  }
  return configured;
}

export function fixedRewardViews(
  configured: readonly StreakFixedReward[],
  grants: readonly StreakGrantView[],
  now: Date,
): PlayerStreakFixedReward[] {
  const grantByDay = new Map(grants.map((grant) => [grant.day, grant]));
  const configuredByDay = new Map(configured.map((reward) => [reward.day, reward]));
  const days = [...new Set([...configuredByDay.keys(), ...grantByDay.keys()])].toSorted(
    (a, b) => a - b,
  );
  return days.flatMap((day): PlayerStreakFixedReward[] => {
    const grant = grantByDay.get(day);
    const reward = configuredByDay.get(day);
    if (!isUnlocked(grant)) {
      return reward
        ? [{ ...reward, state: 'locked', grantId: null, unlockedAt: null, expiresAt: null }]
        : [];
    }
    const terms = capturedTerms(grant, reward);
    return terms
      ? [
          {
            ...terms,
            state: stateOf(grant, now),
            grantId: grant.id,
            unlockedAt: grant.reachedAt.toISOString(),
            expiresAt: grant.expiresAt?.toISOString() ?? null,
          },
        ]
      : [];
  });
}
