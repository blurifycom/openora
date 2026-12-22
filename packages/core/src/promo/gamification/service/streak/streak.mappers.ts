import { promoStreakConfig } from '../../schema/index.js';

export const CONFIG_COLUMNS = {
  enabled: promoStreakConfig.enabled,
  dailyMinWager: promoStreakConfig.dailyMinWager,
  eligibleProducts: promoStreakConfig.eligibleProducts,
  rakebackMilestones: promoStreakConfig.rakebackMilestones,
  fixedRewards: promoStreakConfig.fixedRewards,
};
