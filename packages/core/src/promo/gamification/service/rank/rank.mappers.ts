import type { RankPeriodicBasis } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import type {
  RankPeriodicPayout,
  RankLadder,
  RankPeriodicReward,
  AdminRankPeriodicReward,
  RankPeriodicRewardClaimResult,
} from '../../contract/index.js';
import {
  promoRankTier,
  type PromoRankTier,
  promoRankConfig,
  type PromoRankPeriodicReward,
} from '../../schema/index.js';
import { RANK_PERIOD_KINDS } from './rank-period-kinds.js';

export const RANK_CONFIG_COLUMNS = {
  eligibleProducts: promoRankConfig.eligibleProducts,
  rakebackEligibleProducts: promoRankConfig.rakebackEligibleProducts,
  rankChallengeEligibleProducts: promoRankConfig.rankChallengeEligibleProducts,
  rewards: promoRankConfig.rewards,
  payoutAnchors: promoRankConfig.payoutAnchors,
  payoutCurrency: promoRankConfig.payoutCurrency,
  payInPlayerCurrency: promoRankConfig.payInPlayerCurrency,
  periodicRequiresActivity: promoRankConfig.periodicRequiresActivity,
  periodicMinimumWager: promoRankConfig.periodicMinimumWager,
};

export const toReward = (row: PromoRankPeriodicReward): RankPeriodicReward => ({
  id: row.id,
  kind: row.kind,
  periodKey: row.periodKey,
  periodStart: row.periodStart.toISOString(),
  periodEnd: row.periodEnd.toISOString(),
  currency: row.currency,
  amount: row.amount,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  settledAt: row.settledAt?.toISOString() ?? null,
});

export const toAdminReward = (row: PromoRankPeriodicReward): AdminRankPeriodicReward => ({
  ...toReward(row),
  userId: row.userId,
  tierId: row.tierId,
  ladderCurrency: row.ladderCurrency,
  ladderAmount: row.ladderAmount,
  transactionId: row.transactionId,
});

export const toResult = (row: PromoRankPeriodicReward): RankPeriodicRewardClaimResult => ({
  rewardId: row.id,
  kind: row.kind,
  currency: row.currency,
  amount: row.amount,
});

export const RANK_TIER_COLUMNS = {
  id: promoRankTier.id,
  key: promoRankTier.key,
  name: promoRankTier.name,
  position: promoRankTier.position,
  wagerThreshold: promoRankTier.wagerThreshold,
  rakebackPercent: promoRankTier.rakebackPercent,
  dailyBonus: promoRankTier.dailyBonus,
  weeklyBonus: promoRankTier.weeklyBonus,
  monthlyBonus: promoRankTier.monthlyBonus,
  levelUpBonus: promoRankTier.levelUpBonus,
  dailyBonusPercent: promoRankTier.dailyBonusPercent,
  weeklyBonusPercent: promoRankTier.weeklyBonusPercent,
  monthlyBonusPercent: promoRankTier.monthlyBonusPercent,
  dailyNetLossPercent: promoRankTier.dailyNetLossPercent,
  weeklyNetLossPercent: promoRankTier.weeklyNetLossPercent,
  monthlyNetLossPercent: promoRankTier.monthlyNetLossPercent,
};

type LadderRow = Pick<PromoRankTier, keyof typeof RANK_TIER_COLUMNS | 'currency'>;

export async function readPeriodicPayout(db: DrizzleDb | DrizzleTx): Promise<RankPeriodicPayout> {
  const [config] = await db.select({ rewards: promoRankConfig.rewards }).from(promoRankConfig);
  const modeOf = (kind: (typeof RANK_PERIOD_KINDS)[number]) =>
    config?.rewards[kind]?.payout ?? 'bonus';
  return { daily: modeOf('daily'), weekly: modeOf('weekly'), monthly: modeOf('monthly') };
}

export const toRankLadder = (
  currency: string,
  tiers: readonly LadderRow[],
  periodicBasis: RankPeriodicBasis,
  periodicPayout: RankPeriodicPayout,
): RankLadder => ({
  currency,
  periodicBasis,
  periodicPayout,
  tiers: tiers.map(({ currency: _currency, ...tier }) => tier),
});
