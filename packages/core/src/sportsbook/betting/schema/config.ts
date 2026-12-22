import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  boolean,
  jsonb,
  integer,
  timestamp,
} from 'drizzle-orm/pg-core';
import {
  SPORTSBOOK_PROMOTION_FUNDERS,
  type SportsbookCurrency,
  SPORTSBOOK_CONFIG_DEFAULTS,
  type SportsbookPromotionsConfig,
  SPORTSBOOK_PROMOTIONS_DEFAULTS,
} from '../contract/index.js';

export const sportsbookPromotionFunderEnum = pgEnum(
  'sportsbook_promotion_funder',
  SPORTSBOOK_PROMOTION_FUNDERS,
);

export const sportsbookConfig = pgTable('sportsbook_config', {
  id: uuid().primaryKey().defaultRandom(),
  singletonKey: text().notNull().unique('sportsbook_config_singleton_key_unique').default('global'),
  enabled: boolean().notNull().default(false),
  suspended: boolean().notNull().default(false),
  currencies: jsonb().$type<SportsbookCurrency[]>().notNull().default([]),
  blockedCountries: text()
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  reserveTimeoutSeconds: integer()
    .notNull()
    .default(SPORTSBOOK_CONFIG_DEFAULTS.reserveTimeoutSeconds),
  settlementGraceMinutes: integer()
    .notNull()
    .default(SPORTSBOOK_CONFIG_DEFAULTS.settlementGraceMinutes),
  sessionTtlMinutes: integer().notNull().default(SPORTSBOOK_CONFIG_DEFAULTS.sessionTtlMinutes),
  promotions: jsonb()
    .$type<SportsbookPromotionsConfig>()
    .notNull()
    .default(SPORTSBOOK_PROMOTIONS_DEFAULTS),
  updatedBy: uuid(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
});

export type SportsbookConfigRow = typeof sportsbookConfig.$inferSelect;
