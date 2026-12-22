import { promoRankTier } from '../../schema/index.js';

export const PERIOD_BONUS = {
  daily: {
    amount: promoRankTier.dailyBonus,
    percent: promoRankTier.dailyBonusPercent,
    netLossPercent: promoRankTier.dailyNetLossPercent,
  },
  weekly: {
    amount: promoRankTier.weeklyBonus,
    percent: promoRankTier.weeklyBonusPercent,
    netLossPercent: promoRankTier.weeklyNetLossPercent,
  },
  monthly: {
    amount: promoRankTier.monthlyBonus,
    percent: promoRankTier.monthlyBonusPercent,
    netLossPercent: promoRankTier.monthlyNetLossPercent,
  },
} as const;
