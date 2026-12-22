import { moneyMax } from '@openora/core/server';
import type { StreakRakebackMilestone } from '../../contract/index.js';
import type { StreakRate } from './shared.types.js';

export function activeRakebackRate(
  milestones: readonly StreakRakebackMilestone[],
  current: number,
): StreakRate | null {
  return milestones
    .filter((milestone) => milestone.day <= current)
    .reduce<StreakRate | null>(
      (best, milestone) =>
        best === null
          ? {
              unrankedRatePercent: milestone.unrankedRatePercent,
              rankedUpliftPercent: milestone.rankedUpliftPercent,
            }
          : {
              unrankedRatePercent: moneyMax(
                best.unrankedRatePercent,
                milestone.unrankedRatePercent,
              ),
              rankedUpliftPercent: moneyMax(
                best.rankedUpliftPercent,
                milestone.rankedUpliftPercent,
              ),
            },
      null,
    );
}
