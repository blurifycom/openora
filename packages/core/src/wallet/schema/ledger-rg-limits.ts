import { pgTable, uuid, text, decimal, timestamp, index, integer } from 'drizzle-orm/pg-core';
import {
  GATED_LIMIT_TYPES,
  GATED_LIMIT_PERIODS,
  MONEY_PRECISION,
  MONEY_SCALE,
} from '@openora/core/contracts';

export const ledgerUserLimit = pgTable(
  'ledger_user_limit',
  {
    limitId: uuid().primaryKey(),
    userId: uuid().notNull(),
    type: text({ enum: GATED_LIMIT_TYPES }).notNull(),
    period: text({ enum: GATED_LIMIT_PERIODS }).notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    currency: text(),
    changedAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index('ledger_user_limit_user_id_idx').on(t.userId)],
);

export const ledgerSessionLimit = pgTable('ledger_session_limit', {
  userId: uuid().primaryKey(),
  limitId: uuid().notNull(),
  minutes: integer().notNull(),
  startedAt: timestamp({ withTimezone: true }),
  endsAt: timestamp({ withTimezone: true }),
});

export const ledgerUserLimitVersion = pgTable('ledger_user_limit_version', {
  userId: uuid().primaryKey(),
  version: integer().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
