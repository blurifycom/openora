import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  boolean,
  decimal,
  jsonb,
  timestamp,
  index,
  check,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  PROMO_OFFER_STATUSES,
  type PromoOfferStatus,
  CONTRIBUTION_PERCENT_PRECISION,
  CONTRIBUTION_PERCENT_SCALE,
  MONEY_PRECISION,
  MONEY_SCALE,
  type BonusGrantTerms,
} from '@openora/core/contracts';
import type { PromoOfferRules } from '../contract/index.js';

export const promoOfferStatusEnum = pgEnum('promo_offer_status', PROMO_OFFER_STATUSES);

export const promoOffer = pgTable(
  'promo_offer',
  {
    id: uuid().primaryKey().defaultRandom(),
    key: text().notNull().unique(),
    name: text().notNull(),
    status: promoOfferStatusEnum().$type<PromoOfferStatus>().notNull().default('draft'),
    currency: text().notNull(),
    allCurrencies: boolean().notNull().default(false),
    matchPercent: decimal({
      precision: CONTRIBUTION_PERCENT_PRECISION,
      scale: CONTRIBUTION_PERCENT_SCALE,
    }).notNull(),
    maxGrantAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    minDeposit: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    terms: jsonb().$type<BonusGrantTerms>().notNull(),
    rules: jsonb().$type<PromoOfferRules>().notNull(),
    requiresOptIn: boolean().notNull().default(true),
    validFrom: timestamp({ withTimezone: true }),
    validUntil: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index('promo_offer_status_valid_from_valid_until_idx').on(t.status, t.validFrom, t.validUntil),
    check(
      'promo_offer_match_percent_positive',
      sql`${t.matchPercent} > 0 AND ${t.maxGrantAmount} > 0 AND ${t.minDeposit} >= 0`,
    ),
    check(
      'promo_offer_all_currencies_denomination',
      sql`NOT ${t.allCurrencies} OR ${t.currency} = 'USD'`,
    ),
  ],
);

export const promoOptIn = pgTable(
  'promo_opt_in',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    offerId: uuid()
      .notNull()
      .references(() => promoOffer.id, { onDelete: 'restrict' }),
    accumulatedDeposit: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    grantId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('promo_opt_in_user_id_offer_id_idx').on(t.userId, t.offerId)],
);

export const promoOptInDeposit = pgTable(
  'promo_opt_in_deposit',
  {
    id: uuid().primaryKey().defaultRandom(),
    optInId: uuid()
      .notNull()
      .references(() => promoOptIn.id, { onDelete: 'cascade' }),
    transactionId: uuid().notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('promo_opt_in_deposit_opt_in_id_transaction_id_idx').on(t.optInId, t.transactionId),
  ],
);

export type PromoOfferRow = typeof promoOffer.$inferSelect;

export type PromoOptIn = typeof promoOptIn.$inferSelect;

export type PromoOptInDeposit = typeof promoOptInDeposit.$inferSelect;
