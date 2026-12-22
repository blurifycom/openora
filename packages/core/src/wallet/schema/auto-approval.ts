import { sql } from 'drizzle-orm';
import { pgTable, uuid, decimal, text, timestamp, integer } from 'drizzle-orm/pg-core';
import { MONEY_PRECISION, MONEY_SCALE, type TagKey } from '@openora/core/contracts';

export const autoWithdrawalRule = pgTable('auto_withdrawal_rule', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid().notNull().unique('auto_withdrawal_rule_user_id_unique'),
  threshold: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
  reason: text().notNull(),
  createdBy: uuid().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .$onUpdateFn(() => new Date()),
});

export const walletAutoWithdrawalConfig = pgTable('wallet_auto_withdrawal_config', {
  id: uuid().primaryKey().defaultRandom(),
  singletonKey: text().notNull().unique().default('global'),
  fiatThreshold: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
  cryptoThreshold: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
  excludeRiskFlags: text()
    .array()
    .$type<TagKey[]>()
    .notNull()
    .default(
      sql`ARRAY['high_risk','bonus_abuser','kyc_rejected','withdrawal_review','multi_account']::text[]`,
    ),
  velocityCount: integer().default(3),
  velocityWindowHours: integer().notNull().default(24),
  updatedBy: uuid(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .$onUpdateFn(() => new Date()),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type AutoWithdrawalRuleRow = typeof autoWithdrawalRule.$inferSelect;

export type WalletAutoWithdrawalConfigRow = typeof walletAutoWithdrawalConfig.$inferSelect;
