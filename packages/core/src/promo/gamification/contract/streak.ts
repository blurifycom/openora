import * as z from 'zod';
import {
  ContributionPercentSchema,
  MoneyAmountSchema,
  UuidSchema,
  TimestampSchema,
  CurrencyTickerSchema,
} from '@openora/core/contracts';
import { isAbsentOrPositive, EligibleProductsInputSchema } from './shared.js';
import { oc } from '@orpc/contract';

export const STREAK_CURRENCY = 'USD';

export const STREAK_MAX_DAY = 35;

const STREAK_MAX_ROLLOVER_MULTIPLIER = 1000;

const STREAK_MAX_CLAIM_EXPIRY_DAYS = 365;

export const STREAK_RAKEBACK_MODES = ['unranked', 'ranked'] as const;

export const StreakRakebackModeSchema = z.enum(STREAK_RAKEBACK_MODES);

export type StreakRakebackMode = z.infer<typeof StreakRakebackModeSchema>;

export const STREAK_FIXED_REWARD_STATES = ['locked', 'claimable', 'claimed', 'expired'] as const;

export const StreakFixedRewardStateSchema = z.enum(STREAK_FIXED_REWARD_STATES);

export type StreakFixedRewardState = z.infer<typeof StreakFixedRewardStateSchema>;

export const STREAK_GRANT_OUTCOMES = ['granted', 'restricted', 'reversed', 'expired'] as const;

export type StreakGrantOutcome = (typeof STREAK_GRANT_OUTCOMES)[number];

const isRolloverWithinLimit = (value: string) => {
  const [whole = '0', fraction = ''] = value.split('.');
  if (!/^\d+$/.test(whole)) {
    return true;
  }
  const wholePart = BigInt(whole);
  const limit = BigInt(STREAK_MAX_ROLLOVER_MULTIPLIER);
  return wholePart < limit || (wholePart === limit && !/[1-9]/.test(fraction));
};

const StreakDaySchema = z.number().int().min(1).max(STREAK_MAX_DAY);

export const StreakRakebackMilestoneSchema = z.object({
  day: StreakDaySchema,
  unrankedRatePercent: ContributionPercentSchema,
  rankedUpliftPercent: ContributionPercentSchema,
});

export type StreakRakebackMilestone = z.infer<typeof StreakRakebackMilestoneSchema>;

export const StreakFixedRewardSchema = z.object({
  day: StreakDaySchema,
  amount: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero'),
  rolloverMultiplier: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero').refine(
    isRolloverWithinLimit,
    `must not exceed ${STREAK_MAX_ROLLOVER_MULTIPLIER}`,
  ),
  claimExpiryDays: z.number().int().min(1).max(STREAK_MAX_CLAIM_EXPIRY_DAYS),
  maxBet: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero').nullish(),
});

export type StreakFixedReward = z.infer<typeof StreakFixedRewardSchema>;

const dayOrdered = <Item extends z.ZodType<{ day: number }>>(item: Item) =>
  z
    .array(item)
    .max(STREAK_MAX_DAY)
    .superRefine((rows, ctx) => {
      rows.forEach((row, index) => {
        const previous = rows[index - 1];
        if (previous === undefined || row.day > previous.day) {
          return;
        }
        ctx.addIssue({
          code: 'custom',
          message: row.day === previous.day ? 'two entries share a day' : 'days must ascend',
          path: [index, 'day'],
        });
      });
    });

export const StreakConfigSchema = z.object({
  enabled: z.boolean(),
  dailyMinWager: MoneyAmountSchema,
  eligibleProducts: z.array(z.string().trim().min(1).max(64)).max(50),
  rakebackMilestones: dayOrdered(StreakRakebackMilestoneSchema),
  fixedRewards: dayOrdered(StreakFixedRewardSchema),
});

export type StreakConfig = z.infer<typeof StreakConfigSchema>;

export const SetStreakConfigInputSchema = StreakConfigSchema.extend({
  dailyMinWager: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero'),
  eligibleProducts: EligibleProductsInputSchema,
});

export type StreakConfigInput = z.input<typeof SetStreakConfigInputSchema>;

export const StreakActiveRateSchema = z.object({
  mode: StreakRakebackModeSchema,
  percent: ContributionPercentSchema,
});

export type StreakActiveRate = z.infer<typeof StreakActiveRateSchema>;

export const StreakNextMilestoneSchema = z.object({
  day: StreakDaySchema,
  rakeback: StreakRakebackMilestoneSchema.nullable(),
  fixedReward: StreakFixedRewardSchema.nullable(),
});

export type StreakNextMilestone = z.infer<typeof StreakNextMilestoneSchema>;

export const PlayerStreakFixedRewardSchema = StreakFixedRewardSchema.extend({
  state: StreakFixedRewardStateSchema,
  grantId: UuidSchema.nullable(),
  unlockedAt: TimestampSchema.nullable(),
  expiresAt: TimestampSchema.nullable(),
});

export type PlayerStreakFixedReward = z.infer<typeof PlayerStreakFixedRewardSchema>;

export const PlayerStreakSchema = z.object({
  enabled: z.boolean(),
  current: z.number().int().nonnegative(),
  best: z.number().int().nonnegative(),
  todayWagered: MoneyAmountSchema,
  dailyMinWager: MoneyAmountSchema,
  currency: CurrencyTickerSchema,
  isRanked: z.boolean(),
  activeRate: StreakActiveRateSchema.nullable(),
  nextMilestone: StreakNextMilestoneSchema.nullable(),
  rakebackMilestones: z.array(StreakRakebackMilestoneSchema),
  fixedRewards: z.array(PlayerStreakFixedRewardSchema),
});

export type PlayerStreak = z.infer<typeof PlayerStreakSchema>;

export const StreakForfeitReasonSchema = z.enum(['self_exclusion', 'cooling_off']);

export type StreakForfeitReason = z.infer<typeof StreakForfeitReasonSchema>;

export const ClaimStreakMilestoneInputSchema = z.object({ milestoneGrantId: UuidSchema });

export const StreakClaimResultSchema = z.object({
  outcome: z.enum(['granted', 'restricted']),
});

export type StreakClaimResult = z.infer<typeof StreakClaimResultSchema>;

export const StreakLeaderboardEntrySchema = z.object({
  userId: UuidSchema,
  username: z.string(),
  streak: z.number().int().nonnegative(),
});

export type StreakLeaderboardEntry = z.infer<typeof StreakLeaderboardEntrySchema>;

export const StreakLeaderboardSchema = z.object({
  top: z.array(StreakLeaderboardEntrySchema).max(5),
  ownPosition: z.number().int().positive().nullable(),
});

export type StreakLeaderboard = z.infer<typeof StreakLeaderboardSchema>;

export const streakContract = {
  get: oc.route({ method: 'GET', path: '/promo/streaks' }).output(PlayerStreakSchema),
  claim: oc
    .route({ method: 'POST', path: '/promo/streaks/claim' })
    .input(ClaimStreakMilestoneInputSchema)
    .output(StreakClaimResultSchema),
  leaderboard: oc
    .route({ method: 'GET', path: '/promo/streaks/leaderboard' })
    .output(StreakLeaderboardSchema),
};

export const streakAdminContract = {
  config: {
    get: oc
      .route({ method: 'GET', path: '/backoffice/promo/streaks/config' })
      .output(StreakConfigSchema),

    set: oc
      .route({ method: 'PUT', path: '/backoffice/promo/streaks/config' })
      .input(SetStreakConfigInputSchema)
      .output(StreakConfigSchema),
  },
};
