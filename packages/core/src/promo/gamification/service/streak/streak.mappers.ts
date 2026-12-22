import { promoStreakConfig } from '../../schema/index.js';

export const STREAK_CONFIG_COLUMNS = {
  enabled: promoStreakConfig.enabled,
  dailyMinWager: promoStreakConfig.dailyMinWager,
  eligibleProducts: promoStreakConfig.eligibleProducts,
  rakebackMilestones: promoStreakConfig.rakebackMilestones,
  fixedRewards: promoStreakConfig.fixedRewards,
};
