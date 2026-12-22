import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  boolean,
  jsonb,
  integer,
  timestamp,
  date,
  check,
  uniqueIndex,
  index,
  pgEnum,
} from 'drizzle-orm/pg-core';
import {
  STREAK_CURRENCY,
  type StreakRakebackMilestone,
  type StreakFixedReward,
  type StreakGrantOutcome,
  STREAK_RAKEBACK_MODES,
} from '../contract/index.js';
import { moneyColumn } from './shared.js';

export const promoStreakConfig = pgTable('promo_streak_config', {
  id: uuid().primaryKey().defaultRandom(),
  singletonKey: text().notNull().unique().default('global'),
  enabled: boolean().notNull().default(false),
  currency: text().notNull().default(STREAK_CURRENCY),
  dailyMinWager: moneyColumn().notNull(),
  eligibleProducts: text().array().notNull(),
  rakebackMilestones: jsonb().$type<StreakRakebackMilestone[]>().notNull().default([]),
  fixedRewards: jsonb().$type<StreakFixedReward[]>().notNull().default([]),
  milestones: jsonb().notNull().default([]),
  resetAfterDay: integer().notNull().default(30),
  updatedBy: uuid(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export type PromoStreakConfig = typeof promoStreakConfig.$inferSelect;

export const promoPlayerStreak = pgTable(
  'promo_player_streak',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull().unique(),
    current: integer().notNull().default(0),
    best: integer().notNull().default(0),
    lastQualifyingDay: date(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      'promo_player_streak_counts_non_negative',
      sql`${t.current} >= 0 AND ${t.best} >= 0 AND ${t.current} <= ${t.best}`,
    ),
  ],
);

export type PromoPlayerStreak = typeof promoPlayerStreak.$inferSelect;

export const promoStreakDailyWager = pgTable(
  'promo_streak_daily_wager',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    day: date().notNull(),
    currency: text().notNull(),
    wagered: moneyColumn().notNull().default('0'),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('promo_streak_daily_wager_user_id_day_idx').on(t.userId, t.day),
    check('promo_streak_daily_wager_non_negative', sql`${t.wagered} >= 0`),
  ],
);

export type PromoStreakDailyWager = typeof promoStreakDailyWager.$inferSelect;

export const promoStreakRoundWager = pgTable(
  'promo_streak_round_wager',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    providerName: text().notNull(),
    currency: text().notNull(),
    externalRoundId: text().notNull(),
    day: date().notNull(),
    stake: moneyColumn().notNull(),
    wagered: moneyColumn().notNull(),
  },
  (t) => [
    uniqueIndex('promo_streak_round_wager_round_idx').on(
      t.userId,
      t.providerName,
      t.currency,
      t.externalRoundId,
      t.day,
    ),
    index('promo_streak_round_wager_day_idx').on(t.day),
    check('promo_streak_round_wager_non_negative', sql`${t.stake} >= 0 AND ${t.wagered} >= 0`),
  ],
);

export const promoStreakMilestoneGrant = pgTable(
  'promo_streak_milestone_grant',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    day: integer().notNull(),
    reachedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp({ withTimezone: true }),
    outcome: text().$type<StreakGrantOutcome>(),
    announcedAt: timestamp({ withTimezone: true }),
    amount: moneyColumn(),
    rolloverMultiplier: moneyColumn(),
    claimExpiryDays: integer(),
    maxBet: moneyColumn(),
    expiresAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('promo_streak_milestone_grant_user_id_day_idx').on(t.userId, t.day),
    index('promo_streak_milestone_grant_unsettled_idx')
      .on(t.reachedAt)
      .where(sql`${t.settledAt} is null`),
    check('promo_streak_milestone_grant_day_positive', sql`${t.day} > 0`),
    check(
      'promo_streak_milestone_grant_terms_valid',
      sql`(${t.amount} is null OR ${t.amount} > 0)
        AND (${t.rolloverMultiplier} is null OR ${t.rolloverMultiplier} > 0)
        AND (${t.claimExpiryDays} is null OR ${t.claimExpiryDays} > 0)
        AND (${t.maxBet} is null OR ${t.maxBet} > 0)`,
    ),
  ],
);

export type PromoStreakMilestoneGrant = typeof promoStreakMilestoneGrant.$inferSelect;

export const promoStreakRakebackModeEnum = pgEnum(
  'promo_streak_rakeback_mode',
  STREAK_RAKEBACK_MODES,
);
