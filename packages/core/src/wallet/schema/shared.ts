import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  timestamp,
  decimal,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import {
  WALLET_TRANSACTION_TYPES,
  WALLET_TRANSACTION_STATUSES,
  WALLET_RAILS,
  WAGER_PRODUCTS,
  TURNOVER_STAKE_STATES,
  MONEY_PRECISION,
  MONEY_SCALE,
  type WalletTransactionStatus,
  type WalletRail,
} from '@openora/core/contracts';
import { MANUAL_ADJUSTMENT_DIRECTIONS, type ManualAdjustmentDirection } from '../contract/index.js';
import { walletReconciliationFinding } from './reconciliation.js';

export const walletTransactionTypeEnum = pgEnum(
  'wallet_transaction_type',
  WALLET_TRANSACTION_TYPES,
);

export const walletTransactionStatusEnum = pgEnum(
  'wallet_transaction_status',
  WALLET_TRANSACTION_STATUSES,
);

export const walletRailEnum = pgEnum('wallet_rail', WALLET_RAILS);

export const walletTransactionDirectionEnum = pgEnum(
  'wallet_transaction_direction',
  MANUAL_ADJUSTMENT_DIRECTIONS,
);

export const walletWagerProductEnum = pgEnum('wallet_wager_product', WAGER_PRODUCTS);

export const walletTurnoverStakeStateEnum = pgEnum(
  'wallet_turnover_stake_state',
  TURNOVER_STAKE_STATES,
);

export const wallet = pgTable('wallet', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid().notNull().unique('wallet_user_id_unique'),
  currency: text().notNull().default('USD'),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .$onUpdateFn(() => new Date()),
});

export const walletBalance = pgTable(
  'wallet_balance',
  {
    id: uuid().primaryKey().defaultRandom(),
    walletId: uuid()
      .notNull()
      .references(() => wallet.id),
    currency: text().notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull().default('0'),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [uniqueIndex('wallet_balance_wallet_id_currency_idx').on(t.walletId, t.currency)],
);

export const walletBalanceBaseline = pgTable(
  'wallet_balance_baseline',
  {
    id: uuid().primaryKey().defaultRandom(),
    walletId: uuid()
      .notNull()
      .references(() => wallet.id),
    currency: text().notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    asOf: timestamp({ withTimezone: true }).notNull(),
    runId: uuid(),
    findingId: uuid().references(() => walletReconciliationFinding.id),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('wallet_balance_baseline_wallet_id_currency_as_of_idx').on(
      t.walletId,
      t.currency,
      t.asOf,
    ),
  ],
);

export const walletTransaction = pgTable(
  'wallet_transaction',
  {
    id: uuid().primaryKey().defaultRandom(),
    walletId: uuid()
      .notNull()
      .references(() => wallet.id),
    type: walletTransactionTypeEnum().notNull(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }).notNull(),
    currency: text().notNull(),
    balanceAfter: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    network: text(),
    status: walletTransactionStatusEnum()
      .$type<WalletTransactionStatus>()
      .notNull()
      .default('pending'),
    rail: walletRailEnum().$type<WalletRail>(),
    direction: walletTransactionDirectionEnum().$type<ManualAdjustmentDirection>(),
    requestedBy: uuid(),
    reviewedBy: uuid(),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewReason: text(),
    autoApprovalPivotAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    referenceCurrency: text(),
    referenceAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    referenceRate: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    referenceRateAsOf: timestamp({ withTimezone: true }),
    fee: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    providerName: text(),
    providerRefId: text(),
    externalRoundId: text(),
    wagerProduct: walletWagerProductEnum(),
    wagerRtp: decimal({ precision: 19, scale: 18 }),
    destinationAddress: text(),
    destinationTag: text(),
    destinationWalletId: text(),
    txHash: text(),
    metadata: text(),
    idempotencyKey: uuid(),
    correctionRequestedAmount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    realShare: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    reversedTransactionId: uuid(),
    turnoverContribution: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    turnoverState: walletTurnoverStakeStateEnum(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('wallet_transaction_created_at_idx').on(t.createdAt),
    index('wallet_transaction_wallet_id_created_at_id_idx').on(t.walletId, t.createdAt, t.id),
    index('wallet_transaction_type_idx').on(t.type),
    index('wallet_transaction_rail_idx').on(t.rail),
    index('wallet_transaction_currency_network_idx').on(t.currency, t.network),
    index('wallet_transaction_tx_hash_idx').on(t.txHash),
    index('wallet_transaction_destination_address_idx').on(sql`lower(${t.destinationAddress})`),
    index('wallet_transaction_provider_ref_idx').on(t.providerRefId),
    index('wallet_transaction_status_type_created_at_idx').on(t.status, t.type, t.createdAt),
    index('wallet_transaction_wallet_id_type_status_idx').on(t.walletId, t.type, t.status),
    index('wallet_transaction_wallet_id_status_created_at_idx').on(
      t.walletId,
      t.status,
      t.createdAt,
    ),
    uniqueIndex('wallet_transaction_provider_ref_id_idx')
      .on(t.providerName, t.providerRefId)
      .where(sql`${t.providerRefId} IS NOT NULL`),
    index('wallet_transaction_external_round_id_idx').on(t.externalRoundId),
    index('wallet_transaction_wallet_id_external_round_id_idx')
      .on(t.walletId, t.externalRoundId)
      .where(sql`${t.externalRoundId} IS NOT NULL`),
    uniqueIndex('wallet_transaction_wallet_id_idempotency_key_idx')
      .on(t.walletId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    uniqueIndex('wallet_transaction_reversed_transaction_id_idx')
      .on(t.reversedTransactionId)
      .where(sql`${t.reversedTransactionId} IS NOT NULL`),
  ],
);

type LedgerRow = typeof walletTransaction.$inferSelect;

export type PlayLeg = {
  type: Extract<LedgerRow['type'], 'bet' | 'bet_reversal' | 'win' | 'win_reversal'>;
  direction: NonNullable<LedgerRow['direction']>;
};

export const WAGER_LEGS = [
  { type: 'bet', direction: 'debit' },
  { type: 'bet_reversal', direction: 'credit' },
] as const satisfies readonly PlayLeg[];

export const LOSS_LEGS = [
  ...WAGER_LEGS,
  { type: 'win', direction: 'credit' },
  { type: 'win_reversal', direction: 'debit' },
] as const satisfies readonly PlayLeg[];

export type Wallet = typeof wallet.$inferSelect;

export type WalletTransaction = typeof walletTransaction.$inferSelect;
