import { type RankPeriodicBasis, CONTRIBUTION_PERCENT_SCALE } from '@openora/core/contracts';
import {
  moneySubtract,
  MONEY_ZERO,
  moneyCompare,
  moneyFloorToScale,
  moneyMultiplyDivide,
  moneyMin,
} from '@openora/core/server';

export function upliftWithinEdge(
  tier: {
    rakebackPercent: string;
    dailyBonusPercent: string | null;
    weeklyBonusPercent: string | null;
    monthlyBonusPercent: string | null;
  },
  uplift: string,
  periodicBasis: RankPeriodicBasis,
): string {
  const bonuses =
    periodicBasis === 'margin'
      ? [tier.dailyBonusPercent, tier.weeklyBonusPercent, tier.monthlyBonusPercent]
      : [];
  const headroom = bonuses.reduce<string>(
    (left, percent) => moneySubtract(left, percent ?? MONEY_ZERO),
    moneySubtract('100', tier.rakebackPercent),
  );
  if (
    moneyCompare(headroom, MONEY_ZERO) <= 0 ||
    moneyCompare(tier.rakebackPercent, MONEY_ZERO) <= 0
  ) {
    return MONEY_ZERO;
  }
  const ceiling = moneyFloorToScale(
    moneyMultiplyDivide(headroom, '100', tier.rakebackPercent),
    CONTRIBUTION_PERCENT_SCALE,
  );
  return moneyMin(uplift, ceiling);
}
