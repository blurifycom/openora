import type {
  StreakRakebackMilestone,
  StreakFixedReward,
  StreakNextMilestone,
} from '../../contract/index.js';
import { isUnlocked } from './fixed-reward-views.js';
import type { StreakGrantView } from './streak.types.js';

export function nextMilestoneAfter({
  current,
  rakebackMilestones,
  fixedRewards,
  grants,
}: {
  current: number;
  rakebackMilestones: readonly StreakRakebackMilestone[];
  fixedRewards: readonly StreakFixedReward[];
  grants: readonly StreakGrantView[];
}): StreakNextMilestone | null {
  const unlockedDays = new Set(grants.filter(isUnlocked).map((grant) => grant.day));
  const upcomingRewards = fixedRewards.filter((reward) => !unlockedDays.has(reward.day));
  const days = [...rakebackMilestones, ...upcomingRewards]
    .map((milestone) => milestone.day)
    .filter((day) => day > current);
  if (days.length === 0) {
    return null;
  }
  const day = Math.min(...days);
  return {
    day,
    rakeback: rakebackMilestones.find((milestone) => milestone.day === day) ?? null,
    fixedReward: upcomingRewards.find((reward) => reward.day === day) ?? null,
  };
}
