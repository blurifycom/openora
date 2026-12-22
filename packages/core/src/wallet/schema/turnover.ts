import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  decimal,
  integer,
  timestamp,
  uniqueIndex,
  index,
  jsonb,
} from 'drizzle-orm/pg-core';
import {
  TURNOVER_ENTRY_SOURCES,
  TURNOVER_ENTRY_STATUSES,
  MONEY_PRECISION,
  MONEY_SCALE,
  type WagerProduct,
} from '@openora/core/contracts';
import {
  BONUS_CREDIT_SOURCE_TYPES,
  BONUS_CREDIT_STATUSES,
  type BonusCreditSourceType,
  type BonusCreditStatus,
} from '../contract/index.js';
import { wallet } from './shared.js';

export const walletBonusCreditSourceTypeEnum = pgEnum(
  'wallet_bonus_credit_source_type',
  BONUS_CREDIT_SOURCE_TYPES,
);

export const walletBonusCreditStatusEnum = pgEnum(
  'wallet_bonus_credit_status',
  BONUS_CREDIT_STATUSES,
);

export const walletTurnoverEntrySourceEnum = pgEnum(
  'wallet_turnover_entry_source',
  TURNOVER_ENTRY_SOURCES,
);

export const walletTurnoverEntryStatusEnum = pgEnum(
  'wallet_turnover_entry_status',
  TURNOVER_ENTRY_STATUSES,
);

export const walletTurnover = pgTable('wallet_turnover', {
  userId: uuid().primaryKey(),
  pivotCurrency: text().notNull(),
  required: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull().default('0'),
  progress: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull().default('0'),
  pendingCount: integer().notNull().default(0),
  clearedAt: timestamp({ withTimezone: true }),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const walletTurnoverEntry = pgTable(
  'wallet_turnover_entry',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    source: walletTurnoverEntrySourceEnum().notNull(),
    sourceRef: text().notNull(),
    currency: text().notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    multiplier: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    requiredInCurrency: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    pivotValue: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    required: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    status: walletTurnoverEntryStatusEnum().notNull(),
    pricedAt: timestamp({ withTimezone: true }),
    clearedAt: timestamp({ withTimezone: true }),
    clearedBy: uuid(),
    clearReason: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('wallet_turnover_entry_source_ref_idx').on(t.source, t.sourceRef),
    index('wallet_turnover_entry_user_id_created_at_idx').on(
      t.userId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('wallet_turnover_entry_pending_idx')
      .on(t.userId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const walletTurnoverConfig = pgTable('wallet_turnover_config', {
  id: uuid().primaryKey().defaultRandom(),
  singletonKey: text().notNull().unique().default('global'),
  productPercent: jsonb().$type<Partial<Record<WagerProduct, number>>>().notNull().default({}),
  updatedBy: uuid(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const walletBonusCredit = pgTable(
  'wallet_bonus_credit',
  {
    id: uuid().primaryKey().defaultRandom(),
    walletId: uuid()
      .notNull()
      .references(() => wallet.id),
    userId: uuid().notNull(),
    currency: text().notNull(),
    sourceType: walletBonusCreditSourceTypeEnum().$type<BonusCreditSourceType>().notNull(),
    creditedAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    rolloverMultiplier: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    rolloverRequired: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    rolloverProgress: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE })
      .notNull()
      .default('0'),
    status: walletBonusCreditStatusEnum().$type<BonusCreditStatus>().notNull().default('active'),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('wallet_bonus_credit_user_id_currency_status_idx').on(t.userId, t.currency, t.status),
    index('wallet_bonus_credit_wallet_id_idx').on(t.walletId),
  ],
);

export const walletBonusRolloverConfig = pgTable('wallet_bonus_rollover_config', {
  id: uuid().primaryKey().defaultRandom(),
  singletonKey: text().notNull().unique().default('global'),
  multiplier: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
  updatedBy: uuid(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .$onUpdateFn(() => new Date()),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type WalletBonusCredit = typeof walletBonusCredit.$inferSelect;

export type WalletBonusRolloverConfig = typeof walletBonusRolloverConfig.$inferSelect;
