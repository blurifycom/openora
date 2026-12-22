import * as z from 'zod';
import {
  UuidSchema,
  MoneyAmountSchema,
  ContributionPercentSchema,
  RANK_PERIODIC_BASES,
  CurrencyTickerSchema,
  type WagerProduct,
  WAGER_PRODUCTS,
  RANK_PERIODIC_REWARD_KINDS,
  RANK_PERIODIC_REWARD_STATUSES,
  TimestampSchema,
} from '@openora/core/contracts';
import { PageQuerySchema, paginated } from '@openora/core/contracts/kit';
import { isAbsentOrPositive, EligibleProductsInputSchema } from './shared.js';
import { oc } from '@orpc/contract';

export const RankTierSchema = z.object({
  id: UuidSchema,
  key: z.string().min(1),
  name: z.string().min(1),
  position: z.number().int().nonnegative(),
  wagerThreshold: MoneyAmountSchema,
  rakebackPercent: ContributionPercentSchema,
  dailyBonus: MoneyAmountSchema.nullable(),
  weeklyBonus: MoneyAmountSchema.nullable(),
  monthlyBonus: MoneyAmountSchema.nullable(),
  levelUpBonus: MoneyAmountSchema.nullable(),
  dailyBonusPercent: ContributionPercentSchema.nullable(),
  weeklyBonusPercent: ContributionPercentSchema.nullable(),
  monthlyBonusPercent: ContributionPercentSchema.nullable(),
  dailyNetLossPercent: ContributionPercentSchema.nullable(),
  weeklyNetLossPercent: ContributionPercentSchema.nullable(),
  monthlyNetLossPercent: ContributionPercentSchema.nullable(),
});

export type RankTier = z.infer<typeof RankTierSchema>;

const RankPeriodicBasisSchema = z.enum(RANK_PERIODIC_BASES);

export const RANK_PERIODIC_PAYOUT_MODES = ['bonus', 'claim'] as const;

export const RankPeriodicPayoutModeSchema = z.enum(RANK_PERIODIC_PAYOUT_MODES);

export type RankPeriodicPayoutMode = z.infer<typeof RankPeriodicPayoutModeSchema>;

export const RankPeriodicPayoutSchema = z.object({
  daily: RankPeriodicPayoutModeSchema,
  weekly: RankPeriodicPayoutModeSchema,
  monthly: RankPeriodicPayoutModeSchema,
});

export type RankPeriodicPayout = z.infer<typeof RankPeriodicPayoutSchema>;

export const PlayerRankSchema = z.object({
  currency: CurrencyTickerSchema,
  periodicBasis: RankPeriodicBasisSchema,
  periodicPayout: RankPeriodicPayoutSchema,
  lifetimeWagered: MoneyAmountSchema,
  tierId: UuidSchema.nullable(),
  tiers: z.array(RankTierSchema),
});

export type PlayerRank = z.infer<typeof PlayerRankSchema>;

export const RankLadderSchema = z.object({
  currency: CurrencyTickerSchema,
  periodicBasis: RankPeriodicBasisSchema,
  periodicPayout: RankPeriodicPayoutSchema,
  tiers: z.array(RankTierSchema),
});

export type RankLadder = z.infer<typeof RankLadderSchema>;

const MAX_TIERS = 50;

const SubmittedTierSchema = RankTierSchema.omit({ id: true, position: true }).extend({
  id: UuidSchema.optional(),
  dailyBonusPercent: ContributionPercentSchema.nullable().optional(),
  weeklyBonusPercent: ContributionPercentSchema.nullable().optional(),
  monthlyBonusPercent: ContributionPercentSchema.nullable().optional(),
  dailyNetLossPercent: ContributionPercentSchema.nullable().optional(),
  weeklyNetLossPercent: ContributionPercentSchema.nullable().optional(),
  monthlyNetLossPercent: ContributionPercentSchema.nullable().optional(),
});

export type SubmittedRankTier = z.infer<typeof SubmittedTierSchema>;

export const SetRankLadderInputSchema = z.object({
  currency: CurrencyTickerSchema,
  tiers: z
    .array(SubmittedTierSchema)
    .min(1)
    .max(MAX_TIERS)
    .refine(
      (tiers) => new Set(tiers.map((tier) => tier.key)).size === tiers.length,
      'two tiers share a key',
    )
    .refine((tiers) => {
      const ids = tiers.flatMap((tier) => (tier.id === undefined ? [] : [tier.id]));
      return new Set(ids).size === ids.length;
    }, 'two entries target the same tier')
    .refine(
      (tiers) =>
        tiers.every((tier) => BONUS_FIELDS.every((field) => isAbsentOrPositive(tier[field]))),
      'a bonus amount is either absent or above zero',
    )
    .refine(
      (tiers) =>
        tiers.every((tier) =>
          PERCENT_FIELDS.every((field) => isAbsentOrPositive(tier[field] ?? null)),
        ),
      'a bonus percent is either absent or above zero',
    )
    .refine(
      (tiers) =>
        tiers.every((tier) =>
          NET_LOSS_PERCENT_FIELDS.every((field) => isAbsentOrPositive(tier[field] ?? null)),
        ),
      'a net loss percent is either absent or above zero',
    )
    .refine(
      (tiers) => !tiers.some(paysOverHouseEdge),
      'rakeback and the bonus percents of a tier add up to at most 100',
    ),
});

export type SetRankLadderInput = z.infer<typeof SetRankLadderInputSchema>;

const BONUS_FIELDS = ['dailyBonus', 'weeklyBonus', 'monthlyBonus', 'levelUpBonus'] as const;

const PERCENT_FIELDS = ['dailyBonusPercent', 'weeklyBonusPercent', 'monthlyBonusPercent'] as const;

const NET_LOSS_PERCENT_FIELDS = [
  'dailyNetLossPercent',
  'weeklyNetLossPercent',
  'monthlyNetLossPercent',
] as const;

const hundredths = (percent: string | null | undefined) => {
  const [whole = '0', fraction = ''] = (percent ?? '0').split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
};

export const paysOverHouseEdge = (tier: {
  rakebackPercent: string;
  dailyBonusPercent?: string | null | undefined;
  weeklyBonusPercent?: string | null | undefined;
  monthlyBonusPercent?: string | null | undefined;
}) =>
  hundredths(tier.rakebackPercent) +
    PERCENT_FIELDS.reduce((sum, field) => sum + hundredths(tier[field]), 0) >
  100 * 100;

export const RANK_PAYOUT_KINDS = ['levelUp', 'daily', 'weekly', 'monthly'] as const;

export const RankPayoutKindSchema = z.enum(RANK_PAYOUT_KINDS);

export type RankPayoutKind = z.infer<typeof RankPayoutKindSchema>;

const MAX_EXPIRY_DAYS = 365;

export const RankRewardTermsSchema = z.object({
  wageringMultiplier: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero'),
  expiryDays: z.number().int().positive().max(MAX_EXPIRY_DAYS),
  maxBet: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero').nullish(),
  maxWinMultiplier: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero').nullish(),
});

export type RankRewardTerms = z.infer<typeof RankRewardTermsSchema>;

const RankLevelUpRewardTermsSchema = RankRewardTermsSchema.extend({
  payout: z.literal('bonus').optional(),
});

export const RankPeriodicRewardTermsSchema = z.union([
  RankRewardTermsSchema.extend({ payout: z.literal('bonus').optional() }),
  z.object({ payout: z.literal('claim') }),
]);

export type RankPeriodicRewardTerms = z.infer<typeof RankPeriodicRewardTermsSchema>;

export const RankPayoutAnchorsSchema = z.object({
  dailyHour: z.number().int().min(0).max(23),
  weeklyDay: z.number().int().min(1).max(7),
  monthlyDay: z.number().int().min(1).max(28),
});

export type RankPayoutAnchors = z.infer<typeof RankPayoutAnchorsSchema>;

export const DEFAULT_PAYOUT_ANCHORS: RankPayoutAnchors = {
  dailyHour: 0,
  weeklyDay: 1,
  monthlyDay: 1,
};

export const DEFAULT_RANK_PERK_PRODUCTS = [
  'casino',
  'live-casino',
  'pvp',
] as const satisfies readonly WagerProduct[];

const RankPerkProductsSchema = z.array(z.enum(WAGER_PRODUCTS)).max(WAGER_PRODUCTS.length);

export const RankConfigSchema = z.object({
  payoutCurrency: CurrencyTickerSchema.nullish(),
  payInPlayerCurrency: z.boolean().prefault(false),
  periodicRequiresActivity: z.boolean().prefault(true),
  periodicMinimumWager: MoneyAmountSchema.refine(
    isAbsentOrPositive,
    'must be above zero',
  ).nullish(),
  eligibleProducts: z.array(z.string().trim().min(1).max(64)).max(50),
  rakebackEligibleProducts: RankPerkProductsSchema,
  rankChallengeEligibleProducts: RankPerkProductsSchema,
  rewards: z
    .object({
      levelUp: RankLevelUpRewardTermsSchema,
      daily: RankPeriodicRewardTermsSchema,
      weekly: RankPeriodicRewardTermsSchema,
      monthly: RankPeriodicRewardTermsSchema,
    })
    .partial(),
  payoutAnchors: RankPayoutAnchorsSchema.prefault(DEFAULT_PAYOUT_ANCHORS),
});

export type RankConfig = z.infer<typeof RankConfigSchema>;

export const SetRankConfigInputSchema = RankConfigSchema.extend({
  eligibleProducts: EligibleProductsInputSchema,
  rakebackEligibleProducts: EligibleProductsInputSchema.optional(),
  rankChallengeEligibleProducts: EligibleProductsInputSchema.optional(),
});

export type SetRankConfigInput = z.infer<typeof SetRankConfigInputSchema>;

export type RankConfigInput = z.input<typeof SetRankConfigInputSchema>;

const MAX_LOOKUP_IDS = 100;

export const RankLookupInputSchema = z.object({
  userIds: z.array(UuidSchema).min(1).max(MAX_LOOKUP_IDS),
});

export type RankLookupInput = z.infer<typeof RankLookupInputSchema>;

export const RankLookupEntrySchema = z.object({
  userId: UuidSchema,
  tierKey: z.string().nullable(),
  tierName: z.string().nullable(),
});

export type RankLookupEntry = z.infer<typeof RankLookupEntrySchema>;

export const RankPlayersEntrySchema = z.object({
  tierId: UuidSchema,
  players: z.number().int().nonnegative(),
});

export type RankPlayersEntry = z.infer<typeof RankPlayersEntrySchema>;

export const RankPeriodicRewardKindSchema = z.enum(RANK_PERIODIC_REWARD_KINDS);

export type RankPeriodicRewardKind = z.infer<typeof RankPeriodicRewardKindSchema>;

export const RankPeriodicRewardStatusSchema = z.enum(RANK_PERIODIC_REWARD_STATUSES);

export type RankPeriodicRewardStatus = z.infer<typeof RankPeriodicRewardStatusSchema>;

export const RANK_REWARD_CLAIM_BLOCKERS = ['restricted', 'account_blocked'] as const;

export const RankRewardClaimBlockerSchema = z.enum(RANK_REWARD_CLAIM_BLOCKERS);

export type RankRewardClaimBlocker = z.infer<typeof RankRewardClaimBlockerSchema>;

export const RankPeriodicRewardSchema = z.object({
  id: UuidSchema,
  kind: RankPeriodicRewardKindSchema,
  periodKey: z.string(),
  periodStart: TimestampSchema,
  periodEnd: TimestampSchema,
  currency: CurrencyTickerSchema,
  amount: MoneyAmountSchema,
  status: RankPeriodicRewardStatusSchema,
  createdAt: TimestampSchema,
  settledAt: TimestampSchema.nullable(),
});

export type RankPeriodicReward = z.infer<typeof RankPeriodicRewardSchema>;

export const RANK_REWARDS_RECENT_LIMIT = 20;

export const RANK_REWARDS_CLAIMABLE_LIMIT = 100;

export const RANK_PERIODIC_REWARD_PROVIDER_NAME = 'rank-periodic-reward';

export const RankPeriodicRewardsSchema = z.object({
  claimable: z.array(RankPeriodicRewardSchema).max(RANK_REWARDS_CLAIMABLE_LIMIT),
  recent: z.array(RankPeriodicRewardSchema).max(RANK_REWARDS_RECENT_LIMIT),
  claimBlockedBy: RankRewardClaimBlockerSchema.nullable(),
});

export type RankPeriodicRewards = z.infer<typeof RankPeriodicRewardsSchema>;

export const ClaimRankPeriodicRewardInputSchema = z.object({
  rewardId: UuidSchema,
  idempotencyKey: UuidSchema,
});

export const RankPeriodicRewardClaimResultSchema = z.object({
  rewardId: UuidSchema,
  kind: RankPeriodicRewardKindSchema,
  currency: CurrencyTickerSchema,
  amount: MoneyAmountSchema,
});

export type RankPeriodicRewardClaimResult = z.infer<typeof RankPeriodicRewardClaimResultSchema>;

export const AdminRankPeriodicRewardSchema = RankPeriodicRewardSchema.extend({
  userId: UuidSchema,
  tierId: UuidSchema,
  ladderCurrency: CurrencyTickerSchema,
  ladderAmount: MoneyAmountSchema,
  transactionId: UuidSchema.nullable(),
});

export type AdminRankPeriodicReward = z.infer<typeof AdminRankPeriodicRewardSchema>;

export const ListRankPeriodicRewardsInputSchema = PageQuerySchema.extend({
  userId: UuidSchema.optional(),
  status: RankPeriodicRewardStatusSchema.optional(),
  kind: RankPeriodicRewardKindSchema.optional(),
});

export type ListRankPeriodicRewardsInput = z.infer<typeof ListRankPeriodicRewardsInputSchema>;

export const rankContract = {
  get: oc.route({ method: 'GET', path: '/promo/ranks' }).output(PlayerRankSchema),

  ladder: oc.route({ method: 'GET', path: '/promo/ranks/ladder' }).output(RankLadderSchema),

  lookup: oc
    .route({ method: 'POST', path: '/promo/ranks/lookup' })
    .input(RankLookupInputSchema)
    .output(z.array(RankLookupEntrySchema)),

  players: oc
    .route({ method: 'GET', path: '/promo/ranks/players' })
    .output(z.array(RankPlayersEntrySchema)),

  rewards: oc
    .route({ method: 'GET', path: '/promo/ranks/rewards' })
    .output(RankPeriodicRewardsSchema),

  claimReward: oc
    .route({ method: 'POST', path: '/promo/ranks/rewards/{rewardId}/claim' })
    .input(ClaimRankPeriodicRewardInputSchema)
    .output(RankPeriodicRewardClaimResultSchema),
};

export const rankAdminContract = {
  get: oc.route({ method: 'GET', path: '/backoffice/promo/ranks' }).output(RankLadderSchema),

  set: oc
    .route({ method: 'PUT', path: '/backoffice/promo/ranks' })
    .input(SetRankLadderInputSchema)
    .output(RankLadderSchema),

  rewards: oc
    .route({ method: 'GET', path: '/backoffice/promo/ranks/rewards' })
    .input(ListRankPeriodicRewardsInputSchema)
    .output(paginated(AdminRankPeriodicRewardSchema)),

  config: {
    get: oc
      .route({ method: 'GET', path: '/backoffice/promo/ranks/config' })
      .output(RankConfigSchema),

    set: oc
      .route({ method: 'PUT', path: '/backoffice/promo/ranks/config' })
      .input(SetRankConfigInputSchema)
      .output(RankConfigSchema),
  },
};
