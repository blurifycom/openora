import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  timestamp,
  uniqueIndex,
  index,
  check,
  bigserial,
  jsonb,
} from 'drizzle-orm/pg-core';
import { WALLET_CORRECTION_DEBIT_TYPES } from '@openora/core/contracts';
import {
  SPORTSBOOK_DEBT_STATUSES,
  SPORTSBOOK_DEBT_ACTIONS,
  type SportsbookDebt,
} from '../contract/index.js';
import { sportsbookBet } from './bet.js';
import { moneyAmount } from './shared.js';

export const sportsbookDebtStatusEnum = pgEnum('sportsbook_debt_status', SPORTSBOOK_DEBT_STATUSES);

export const sportsbookDebtActionEnum = pgEnum(
  'sportsbook_debt_action_kind',
  SPORTSBOOK_DEBT_ACTIONS,
);

export const sportsbookDebtShortfallTypeEnum = pgEnum(
  'sportsbook_debt_shortfall_type',
  WALLET_CORRECTION_DEBIT_TYPES,
);

export const sportsbookPlayerDebt = pgTable(
  'sportsbook_player_debt',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    currency: text().notNull(),
    owed: moneyAmount().notNull().default('0'),
    collected: moneyAmount().notNull().default('0'),
    writtenOff: moneyAmount().notNull().default('0'),
    outstanding: moneyAmount().notNull().default('0'),
    status: sportsbookDebtStatusEnum().notNull().default('open'),
    writtenOffBy: uuid(),
    writtenOffReason: text(),
    writtenOffAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('sportsbook_player_debt_user_id_currency_idx').on(t.userId, t.currency),
    index('sportsbook_player_debt_status_updated_at_idx').on(t.status, t.updatedAt),
    index('sportsbook_player_debt_updated_at_idx').on(t.updatedAt, t.id),
    check(
      'sportsbook_player_debt_outstanding_check',
      sql`${t.outstanding} = ${t.owed} - ${t.collected} - ${t.writtenOff} AND ${t.outstanding} >= 0 AND ${t.owed} >= 0 AND ${t.collected} >= 0 AND ${t.writtenOff} >= 0`,
    ),
  ],
);

export const sportsbookDebtShortfall = pgTable(
  'sportsbook_debt_shortfall',
  {
    id: uuid().primaryKey().defaultRandom(),
    seq: bigserial({ mode: 'number' }).notNull(),
    debtId: uuid()
      .notNull()
      .references(() => sportsbookPlayerDebt.id),
    betId: uuid()
      .notNull()
      .references(() => sportsbookBet.id),
    type: sportsbookDebtShortfallTypeEnum().notNull(),
    amount: moneyAmount().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('sportsbook_debt_shortfall_debt_id_seq_idx').on(t.debtId, t.seq),
    check('sportsbook_debt_shortfall_amount_check', sql`${t.amount} > 0`),
  ],
);

export const sportsbookDebtAction = pgTable('sportsbook_debt_action', {
  id: uuid().primaryKey().defaultRandom(),
  idempotencyKey: uuid().notNull().unique('sportsbook_debt_action_idempotency_key_unique'),
  debtId: uuid()
    .notNull()
    .references(() => sportsbookPlayerDebt.id),
  action: sportsbookDebtActionEnum().notNull(),
  reason: text(),
  result: jsonb().$type<SportsbookDebt>().notNull(),
  actorId: uuid().notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export type SportsbookPlayerDebtRow = typeof sportsbookPlayerDebt.$inferSelect;

export type SportsbookDebtShortfallRow = typeof sportsbookDebtShortfall.$inferSelect;
