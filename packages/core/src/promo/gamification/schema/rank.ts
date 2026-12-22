import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  integer,
  decimal,
  timestamp,
  check,
  index,
  jsonb,
  boolean,
  uniqueIndex,
  pgEnum,
} from 'drizzle-orm/pg-core';
import {
  CONTRIBUTION_PERCENT_PRECISION,
  CONTRIBUTION_PERCENT_SCALE,
  type WagerProduct,
} from '@openora/core/contracts';
import {
  type RankConfig,
  DEFAULT_RANK_PERK_PRODUCTS,
  type RankPayoutAnchors,
  type RankPayoutKind,
  RANK_PERIODIC_REWARD_KINDS,
  RANK_PERIODIC_REWARD_STATUSES,
  type RankPeriodicRewardTerms,
} from '../contract/index.js';
import { moneyColumn, percent } from './shared.js';

export const promoRankTier = pgTable(
  'promo_rank_tier',
  {
    id: uuid().primaryKey().defaultRandom(),
    key: text().notNull().unique(),
    name: text().notNull(),
    position: integer().notNull(),
    currency: text().notNull(),
    wagerThreshold: moneyColumn().notNull(),
    rakebackPercent: decimal({
      precision: CONTRIBUTION_PERCENT_PRECISION,
      scale: CONTRIBUTION_PERCENT_SCALE,
    }).notNull(),
    dailyBonus: moneyColumn(),
    weeklyBonus: moneyColumn(),
    monthlyBonus: moneyColumn(),
    levelUpBonus: moneyColumn(),
    dailyBonusPercent: percent(),
    weeklyBonusPercent: percent(),
    monthlyBonusPercent: percent(),
    dailyNetLossPercent: percent(),
    weeklyNetLossPercent: percent(),
    monthlyNetLossPercent: percent(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      'promo_rank_tier_bounds',
      sql`${t.position} >= 0 AND ${t.wagerThreshold} >= 0
        AND ${t.rakebackPercent} >= 0 AND ${t.rakebackPercent} <= 100
        AND (${t.dailyBonus} is null OR ${t.dailyBonus} > 0)
        AND (${t.weeklyBonus} is null OR ${t.weeklyBonus} > 0)
        AND (${t.monthlyBonus} is null OR ${t.monthlyBonus} > 0)
        AND (${t.levelUpBonus} is null OR ${t.levelUpBonus} > 0)`,
    ),
    check(
      'promo_rank_tier_bonus_percent_bounds',
      sql`(${t.dailyBonusPercent} is null OR (${t.dailyBonusPercent} > 0 AND ${t.dailyBonusPercent} <= 100))
        AND (${t.weeklyBonusPercent} is null OR (${t.weeklyBonusPercent} > 0 AND ${t.weeklyBonusPercent} <= 100))
        AND (${t.monthlyBonusPercent} is null OR (${t.monthlyBonusPercent} > 0 AND ${t.monthlyBonusPercent} <= 100))`,
    ),
    check(
      'promo_rank_tier_net_loss_percent_bounds',
      sql`(${t.dailyNetLossPercent} is null OR (${t.dailyNetLossPercent} > 0 AND ${t.dailyNetLossPercent} <= 100))
        AND (${t.weeklyNetLossPercent} is null OR (${t.weeklyNetLossPercent} > 0 AND ${t.weeklyNetLossPercent} <= 100))
        AND (${t.monthlyNetLossPercent} is null OR (${t.monthlyNetLossPercent} > 0 AND ${t.monthlyNetLossPercent} <= 100))`,
    ),
    check(
      'promo_rank_tier_total_percent',
      sql`${t.rakebackPercent} + coalesce(${t.dailyBonusPercent}, 0)
        + coalesce(${t.weeklyBonusPercent}, 0) + coalesce(${t.monthlyBonusPercent}, 0) <= 100`,
    ),
  ],
);

export type PromoRankTier = typeof promoRankTier.$inferSelect;

export const promoPlayerRank = pgTable(
  'promo_player_rank',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull().unique(),
    currency: text().notNull(),
    lifetimeWagered: moneyColumn().notNull().default('0'),
    tierId: uuid().references(() => promoRankTier.id),
    announcedTierId: uuid(),
    lastWageredAt: timestamp({ withTimezone: true }),
    rakebackBoostPercent: decimal({
      precision: CONTRIBUTION_PERCENT_PRECISION,
      scale: CONTRIBUTION_PERCENT_SCALE,
    }),
    rakebackBoostExpiresAt: timestamp({ withTimezone: true }),
    lastClaimableNotifiedAt: timestamp({ withTimezone: true }),
    rakebackReminderCheckedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check('promo_player_rank_lifetime_wagered_non_negative', sql`${t.lifetimeWagered} >= 0`),
    index('promo_player_rank_unannounced_idx')
      .on(t.userId)
      .where(sql`${t.announcedTierId} IS DISTINCT FROM ${t.tierId}`),
  ],
);

export type PromoPlayerRank = typeof promoPlayerRank.$inferSelect;

export type RankRewards = RankConfig['rewards'];

export const promoRankConfig = pgTable('promo_rank_config', {
  id: uuid().primaryKey().defaultRandom(),
  singletonKey: text().notNull().unique().default('global'),
  eligibleProducts: text().array().notNull(),
  rakebackEligibleProducts: text()
    .array()
    .$type<WagerProduct[]>()
    .notNull()
    .default([...DEFAULT_RANK_PERK_PRODUCTS]),
  rankChallengeEligibleProducts: text()
    .array()
    .$type<WagerProduct[]>()
    .notNull()
    .default([...DEFAULT_RANK_PERK_PRODUCTS]),
  rewards: jsonb().$type<RankRewards>().notNull().default({}),
  payoutCurrency: text(),
  payInPlayerCurrency: boolean().notNull().default(false),
  periodicRequiresActivity: boolean().notNull().default(true),
  periodicMinimumWager: moneyColumn(),
  payoutAnchors: jsonb()
    .$type<RankPayoutAnchors>()
    .notNull()
    .default({ dailyHour: 0, weeklyDay: 1, monthlyDay: 1 }),
  paidThrough: jsonb().$type<Partial<Record<RankPayoutKind, string>>>().notNull().default({}),
  updatedBy: uuid(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type PromoRankConfig = typeof promoRankConfig.$inferSelect;

export const promoRankPeriodWager = pgTable(
  'promo_rank_period_wager',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    kind: text().$type<RankPayoutKind>().notNull(),
    periodKey: text().notNull(),
    currency: text().notNull(),
    wagered: moneyColumn().notNull().default('0'),
    margin: moneyColumn().notNull().default('0'),
    netLoss: moneyColumn().notNull().default('0'),
    staked: boolean().notNull().default(true),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('promo_rank_period_wager_user_id_kind_period_key_idx').on(
      t.userId,
      t.kind,
      t.periodKey,
    ),
    index('promo_rank_period_wager_kind_period_key_idx').on(t.kind, t.periodKey),
    index('promo_rank_period_wager_kind_updated_at_idx').on(t.kind, t.updatedAt),
    check('promo_rank_period_wager_non_negative', sql`${t.wagered} >= 0`),
    check('promo_rank_period_wager_margin_non_negative', sql`${t.margin} >= 0`),
  ],
);

export type PromoRankPeriodWager = typeof promoRankPeriodWager.$inferSelect;

export const promoRankRoundWager = pgTable(
  'promo_rank_round_wager',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    providerName: text().notNull(),
    externalRoundId: text().notNull(),
    currency: text().notNull(),
    ladderCurrency: text().notNull(),
    stake: moneyColumn().notNull(),
    margin: moneyColumn().notNull(),
    ladderStake: moneyColumn().notNull().default('0'),
    ladderWin: moneyColumn().notNull().default('0'),
    netLossCounted: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('promo_rank_round_wager_round_idx').on(
      t.userId,
      t.providerName,
      t.currency,
      t.externalRoundId,
      t.ladderCurrency,
    ),
    index('promo_rank_round_wager_created_idx').on(t.createdAt),
    check(
      'promo_rank_round_wager_non_negative',
      sql`${t.stake} >= 0 AND ${t.margin} >= 0 AND ${t.ladderStake} >= 0 AND ${t.ladderWin} >= 0`,
    ),
  ],
);

export const promoRankLevelUp = pgTable(
  'promo_rank_level_up',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    tierId: uuid().notNull(),
    currency: text().notNull(),
    amount: moneyColumn().notNull(),
    reachedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp({ withTimezone: true }),
    outcome: text(),
    grantId: uuid(),
  },
  (t) => [
    uniqueIndex('promo_rank_level_up_user_id_tier_id_idx').on(t.userId, t.tierId),
    index('promo_rank_level_up_unsettled_idx')
      .on(t.reachedAt)
      .where(sql`${t.settledAt} is null`),
    check('promo_rank_level_up_amount_positive', sql`${t.amount} > 0`),
  ],
);

export type PromoRankLevelUp = typeof promoRankLevelUp.$inferSelect;

export const promoRankPeriodicRewardKindEnum = pgEnum(
  'promo_rank_periodic_reward_kind',
  RANK_PERIODIC_REWARD_KINDS,
);

export const promoRankPeriodicRewardStatusEnum = pgEnum(
  'promo_rank_periodic_reward_status',
  RANK_PERIODIC_REWARD_STATUSES,
);

export const promoRankPeriodicReward = pgTable(
  'promo_rank_periodic_reward',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    kind: promoRankPeriodicRewardKindEnum().notNull(),
    periodKey: text().notNull(),
    periodStart: timestamp({ withTimezone: true }).notNull(),
    periodEnd: timestamp({ withTimezone: true }).notNull(),
    tierId: uuid().notNull(),
    ladderCurrency: text().notNull(),
    ladderAmount: moneyColumn().notNull(),
    currency: text().notNull(),
    amount: moneyColumn().notNull(),
    status: promoRankPeriodicRewardStatusEnum().notNull().default('claimable'),
    idempotencyKey: text(),
    transactionId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('promo_rank_periodic_reward_user_id_kind_period_key_idx').on(
      t.userId,
      t.kind,
      t.periodKey,
    ),
    uniqueIndex('promo_rank_periodic_reward_user_id_idempotency_key_idx')
      .on(t.userId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    index('promo_rank_periodic_reward_user_id_status_idx').on(t.userId, t.status),
    index('promo_rank_periodic_reward_claimable_idx')
      .on(t.currency, t.userId)
      .where(sql`${t.status} = 'claimable'`),
    index('promo_rank_periodic_reward_created_at_idx').on(t.createdAt),
    index('promo_rank_periodic_reward_settled_at_idx')
      .on(t.settledAt)
      .where(sql`${t.status} <> 'claimable'`),
    check(
      'promo_rank_periodic_reward_amounts_positive',
      sql`${t.amount} > 0 AND ${t.ladderAmount} > 0`,
    ),
    check(
      'promo_rank_periodic_reward_settlement',
      sql`(${t.status} = 'claimable') = (${t.settledAt} is null) AND (${t.status} = 'claimable') = (${t.transactionId} is null)`,
    ),
  ],
);

export type PromoRankPeriodicReward = typeof promoRankPeriodicReward.$inferSelect;

export const promoRankPeriodPayout = pgTable(
  'promo_rank_period_payout',
  {
    id: uuid().primaryKey().defaultRandom(),
    kind: promoRankPeriodicRewardKindEnum().notNull(),
    periodKey: text().notNull(),
    terms: jsonb().$type<RankPeriodicRewardTerms>().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('promo_rank_period_payout_kind_period_key_idx').on(t.kind, t.periodKey)],
);
