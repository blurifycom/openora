import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  check,
  index,
  uniqueIndex,
  integer,
} from 'drizzle-orm/pg-core';
import type { RacePositions, RaceEligibleProducts } from '../contract/index.js';
import { moneyColumn } from './shared.js';

export const promoRace = pgTable(
  'promo_race',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    currency: text().notNull(),
    startAt: timestamp({ withTimezone: true }).notNull(),
    endAt: timestamp({ withTimezone: true }).notNull(),
    prizePool: moneyColumn().notNull(),
    positions: jsonb().$type<RacePositions>().notNull(),
    eligibleProducts: text().array().notNull().$type<RaceEligibleProducts>(),
    closedAt: timestamp({ withTimezone: true }),
    createdBy: uuid(),
    updatedBy: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check('promo_race_prize_pool_positive', sql`${t.prizePool} > 0`),
    check('promo_race_dates_ordered', sql`${t.endAt} > ${t.startAt}`),
    check('promo_race_eligible_products_set', sql`cardinality(${t.eligibleProducts}) > 0`),
    index('promo_race_open_idx')
      .on(t.startAt, t.endAt)
      .where(sql`${t.closedAt} is null`),
  ],
);

export type PromoRace = typeof promoRace.$inferSelect;

export const promoRaceWager = pgTable(
  'promo_race_wager',
  {
    id: uuid().primaryKey().defaultRandom(),
    raceId: uuid()
      .notNull()
      .references(() => promoRace.id),
    userId: uuid().notNull(),
    currency: text().notNull(),
    wagered: moneyColumn().notNull().default('0'),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex('promo_race_wager_race_id_user_id_idx').on(t.raceId, t.userId),
    index('promo_race_wager_race_id_wagered_idx').on(t.raceId, t.wagered),
    check('promo_race_wager_non_negative', sql`${t.wagered} >= 0`),
  ],
);

export type PromoRaceWager = typeof promoRaceWager.$inferSelect;

export const promoRaceRoundWager = pgTable(
  'promo_race_round_wager',
  {
    id: uuid().primaryKey().defaultRandom(),
    raceId: uuid()
      .notNull()
      .references(() => promoRace.id, { onDelete: 'cascade' }),
    userId: uuid().notNull(),
    providerName: text().notNull(),
    currency: text().notNull(),
    externalRoundId: text().notNull(),
    stake: moneyColumn().notNull(),
    wagered: moneyColumn().notNull(),
  },
  (t) => [
    uniqueIndex('promo_race_round_wager_round_idx').on(
      t.raceId,
      t.userId,
      t.providerName,
      t.currency,
      t.externalRoundId,
    ),
    index('promo_race_round_wager_user_id_external_round_id_idx').on(t.userId, t.externalRoundId),
    check('promo_race_round_wager_non_negative', sql`${t.stake} >= 0 AND ${t.wagered} >= 0`),
  ],
);

export const promoRacePayout = pgTable(
  'promo_race_payout',
  {
    id: uuid().primaryKey().defaultRandom(),
    raceId: uuid()
      .notNull()
      .references(() => promoRace.id),
    userId: uuid().notNull(),
    position: integer().notNull(),
    amount: moneyColumn().notNull(),
    currency: text().notNull(),
    settledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    grantId: uuid(),
    outcome: text().notNull(),
  },
  (t) => [
    uniqueIndex('promo_race_payout_race_id_user_id_idx').on(t.raceId, t.userId),
    check('promo_race_payout_position_positive', sql`${t.position} > 0`),
    check('promo_race_payout_amount_non_negative', sql`${t.amount} >= 0`),
  ],
);

export type PromoRacePayout = typeof promoRacePayout.$inferSelect;
