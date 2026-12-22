import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  integer,
  jsonb,
  timestamp,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';
import {
  SPORTSBOOK_BET_STATUSES,
  SPORTSBOOK_BET_RESULTS,
  SPORTSBOOK_CANCEL_REASONS,
  type SportsbookBetLeg,
} from '@openora/core/contracts';
import {
  SPORTSBOOK_TRANSACTION_KINDS,
  SPORTSBOOK_RECONCILE_MAX_ATTEMPTS,
} from '../contract/index.js';
import { sportsbookPromotionFunderEnum } from './config.js';
import { sportsbookSession } from './session.js';
import { moneyAmount } from './shared.js';

export const sportsbookBetStatusEnum = pgEnum('sportsbook_bet_status', SPORTSBOOK_BET_STATUSES);

export const sportsbookBetResultEnum = pgEnum('sportsbook_bet_result', SPORTSBOOK_BET_RESULTS);

export const sportsbookCancelReasonEnum = pgEnum(
  'sportsbook_cancel_reason',
  SPORTSBOOK_CANCEL_REASONS,
);

export const sportsbookTransactionKindEnum = pgEnum(
  'sportsbook_transaction_kind',
  SPORTSBOOK_TRANSACTION_KINDS,
);

export const sportsbookBet = pgTable(
  'sportsbook_bet',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid().notNull(),
    provider: text().notNull(),
    providerBetId: text().notNull(),
    sessionId: uuid()
      .notNull()
      .references(() => sportsbookSession.id),
    currency: text().notNull(),
    currencyDecimals: integer().notNull(),
    status: sportsbookBetStatusEnum().notNull(),
    result: sportsbookBetResultEnum(),
    stake: moneyAmount().notNull(),
    potentialPayout: moneyAmount().notNull(),
    payoutTotal: moneyAmount().notNull().default('0'),
    cashStake: moneyAmount().notNull(),
    voidPayout: moneyAmount().notNull(),
    maxLossRefund: moneyAmount().notNull().default('0'),
    promotionType: text(),
    promotionId: text(),
    promotionFunder: sportsbookPromotionFunderEnum(),
    promotionPotential: moneyAmount(),
    promotionPaid: moneyAmount().notNull().default('0'),
    version: integer().notNull().default(1),
    legs: jsonb().$type<SportsbookBetLeg[]>().notNull(),
    lastLegStartsAt: timestamp({ withTimezone: true }).notNull(),
    reconcileAttempts: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp({ withTimezone: true }),
    settledAt: timestamp({ withTimezone: true }),
    cancelledAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('sportsbook_bet_provider_provider_bet_id_idx').on(t.provider, t.providerBetId),
    index('sportsbook_bet_user_id_created_at_idx').on(t.userId, t.createdAt),
    index('sportsbook_bet_user_id_accepted_at_idx').on(t.userId, t.acceptedAt),
    index('sportsbook_bet_user_id_status_settled_at_idx').on(t.userId, t.status, t.settledAt),
    index('sportsbook_bet_created_at_idx').on(t.createdAt),
    index('sportsbook_bet_accepted_at_idx').on(t.acceptedAt),
    index('sportsbook_bet_status_created_at_idx').on(t.status, t.createdAt, t.id),
    index('sportsbook_bet_reserved_created_at_idx')
      .on(t.createdAt, t.id)
      .where(
        sql`${t.status} = 'reserved' and ${t.reconcileAttempts} < ${sql.raw(String(SPORTSBOOK_RECONCILE_MAX_ATTEMPTS))}`,
      ),
    index('sportsbook_bet_settled_at_idx')
      .on(t.settledAt)
      .where(sql`${t.status} = 'settled'`),
    index('sportsbook_bet_accepted_last_leg_starts_at_idx')
      .on(t.lastLegStartsAt, t.id)
      .where(sql`${t.status} = 'accepted'`),
    check('sportsbook_bet_stake_positive_check', sql`${t.stake} > 0`),
    check('sportsbook_bet_payout_total_non_negative_check', sql`${t.payoutTotal} >= 0`),
    check(
      'sportsbook_bet_cash_stake_check',
      sql`${t.cashStake} IN (0, ${t.stake}) AND (${t.cashStake} = ${t.stake} OR ${t.promotionType} IS NOT NULL)`,
    ),
    check(
      'sportsbook_bet_void_payout_check',
      sql`${t.voidPayout} IN (0, ${t.stake}) AND (${t.cashStake} = 0 OR ${t.voidPayout} = ${t.stake})`,
    ),
    check(
      'sportsbook_bet_max_loss_refund_check',
      sql`${t.maxLossRefund} IN (0, ${t.cashStake}) AND (${t.maxLossRefund} = 0 OR ${t.promotionType} IS NOT NULL)`,
    ),
    check(
      'sportsbook_bet_promotion_paid_check',
      sql`${t.promotionPaid} >= 0 AND ${t.promotionPaid} <= ${t.payoutTotal} AND (${t.promotionPaid} = 0 OR ${t.promotionType} IS NOT NULL) AND (${t.cashStake} > 0 OR ${t.promotionPaid} = ${t.payoutTotal})`,
    ),
    check(
      'sportsbook_bet_promotion_funder_check',
      sql`(${t.promotionType} IS NULL) = (${t.promotionFunder} IS NULL)`,
    ),
    check(
      'sportsbook_bet_result_payout_check',
      sql`(${t.result} IS DISTINCT FROM 'void' OR ${t.payoutTotal} = ${t.voidPayout} OR (${t.cashStake} = 0 AND ${t.payoutTotal} = 0)) AND (${t.result} IS DISTINCT FROM 'lost' OR ${t.payoutTotal} <= ${t.maxLossRefund})`,
    ),
  ],
);

export const sportsbookBetTransaction = pgTable(
  'sportsbook_bet_transaction',
  {
    id: uuid().primaryKey().defaultRandom(),
    provider: text().notNull(),
    providerTxId: text().notNull(),
    providerBetId: text().notNull(),
    betId: uuid().references(() => sportsbookBet.id),
    userId: uuid(),
    kind: sportsbookTransactionKindEnum().notNull(),
    amount: moneyAmount().notNull().default('0'),
    potentialPayout: moneyAmount(),
    legs: jsonb().$type<SportsbookBetLeg[]>(),
    promotionPotential: moneyAmount(),
    betVersion: integer().notNull().default(0),
    fingerprint: text().notNull(),
    result: sportsbookBetResultEnum(),
    cancelReason: sportsbookCancelReasonEnum(),
    walletTransactionIds: uuid()
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    balanceAfter: moneyAmount(),
    currency: text(),
    promotionAmount: moneyAmount(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('sportsbook_bet_transaction_provider_provider_tx_id_idx').on(
      t.provider,
      t.providerTxId,
    ),
    uniqueIndex('sportsbook_bet_transaction_bet_origin_idx')
      .on(t.provider, t.providerBetId)
      .where(sql`${t.kind} = 'reserve' OR ${t.betId} IS NULL`),
    index('sportsbook_bet_transaction_bet_id_created_at_idx').on(t.betId, t.createdAt),
    index('sportsbook_bet_transaction_kind_created_at_idx').on(t.kind, t.createdAt),
    index('sportsbook_bet_transaction_promotion_created_at_idx')
      .on(t.createdAt)
      .where(sql`${t.promotionAmount} > 0`),
  ],
);

export type SportsbookBetRow = typeof sportsbookBet.$inferSelect;

export type SportsbookBetTransactionRow = typeof sportsbookBetTransaction.$inferSelect;
