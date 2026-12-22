import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  check,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { moneyColumn } from './shared.js';

export const promoRankChallengeTier = pgTable(
  'promo_rank_challenge_tier',
  {
    id: uuid().primaryKey().defaultRandom(),
    key: text().notNull().unique(),
    name: text().notNull(),
    position: integer().notNull().unique(),
    currency: text().notNull(),
    wagerThreshold: moneyColumn().notNull(),
    cashAmount: moneyColumn(),
    physicalItem: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      'promo_rank_challenge_tier_bounds',
      sql`${t.position} >= 0 AND ${t.wagerThreshold} >= 0
        AND (${t.cashAmount} is null OR ${t.cashAmount} > 0)
        AND (${t.physicalItem} is not null OR ${t.cashAmount} is not null)`,
    ),
  ],
);

export type PromoRankChallengeTier = typeof promoRankChallengeTier.$inferSelect;

export const promoRankChallengeWager = pgTable(
  'promo_rank_challenge_wager',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull().unique(),
    currency: text().notNull(),
    lifetimeWagered: moneyColumn().notNull().default('0'),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [check('promo_rank_challenge_wager_non_negative', sql`${t.lifetimeWagered} >= 0`)],
);

export type PromoRankChallengeWager = typeof promoRankChallengeWager.$inferSelect;

export const promoRankChallengeClaim = pgTable(
  'promo_rank_challenge_claim',
  {
    id: uuid().primaryKey().defaultRandom(),
    tierId: uuid().notNull(),
    userId: uuid().notNull(),
    currency: text().notNull(),
    cashAmount: moneyColumn(),
    physicalItem: text(),
    claimedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp({ withTimezone: true }),
    outcome: text(),
    cashGrantId: uuid(),
    physicalFulfilledAt: timestamp({ withTimezone: true }),
    physicalFulfilledBy: uuid(),
    physicalFulfillmentNote: text(),
  },
  (t) => [
    uniqueIndex('promo_rank_challenge_claim_tier_id_idx').on(t.tierId),
    index('promo_rank_challenge_claim_unsettled_idx')
      .on(t.claimedAt)
      .where(sql`${t.settledAt} is null`),
    index('promo_rank_challenge_claim_fulfilment_queue_idx')
      .on(t.claimedAt)
      .where(sql`${t.physicalItem} is not null AND ${t.physicalFulfilledAt} is null`),
  ],
);

export type PromoRankChallengeClaim = typeof promoRankChallengeClaim.$inferSelect;
