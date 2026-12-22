import * as z from 'zod';
import { CurrencyTickerSchema, MoneyAmountSchema, UuidSchema } from '../common.js';
import {
  WalletRailSchema,
  WalletTransactionTypeSchema,
  WithdrawalFailureReasonSchema,
} from '../wallet-tx.js';
import { authContextBase } from './shared.js';

const walletTxnBase = z.object({
  userId: UuidSchema,
  amount: MoneyAmountSchema,
  currency: CurrencyTickerSchema,
  transactionId: UuidSchema,
});

export const WITHDRAWAL_REQUEUE_REASONS = [
  'withdrawal_hold',
  'withdrawal_lock',
  'withdrawal_pin_locked',
  'kyc_required',
  'control_check_failed',
  'never_dispatched',
] as const;

export type WithdrawalRequeueReason = (typeof WITHDRAWAL_REQUEUE_REASONS)[number];

export const walletTransactionEvents = {
  'wallet.deposit.completed': walletTxnBase.extend({ playerId: UuidSchema.nullable() }),
  'wallet.deposit.held': walletTxnBase.extend({ playerId: UuidSchema.nullable() }),
  'wallet.withdrawal.completed': walletTxnBase.extend({ playerId: UuidSchema.nullable() }),
  'wallet.withdrawal.requested': walletTxnBase
    .extend({
      playerId: UuidSchema.nullable(),
      rail: WalletRailSchema.optional(),
      network: z.string().nullable().optional(),
      destinationAddress: z.string().nullable().optional(),
      destinationTag: z.string().nullable().optional(),
    })
    .extend(authContextBase.shape),
  'wallet.withdrawal.approved': walletTxnBase
    .extend({ playerId: UuidSchema.nullable(), adminId: UuidSchema })
    .extend(authContextBase.shape),
  'wallet.withdrawal.rejected': walletTxnBase
    .extend({ playerId: UuidSchema.nullable(), adminId: UuidSchema, reason: z.string() })
    .extend(authContextBase.shape),
  'wallet.withdrawal.failed': walletTxnBase.extend({
    playerId: UuidSchema.nullable(),
    adminId: UuidSchema.nullable(),
    reason: WithdrawalFailureReasonSchema.nullable().optional(),
  }),
  'wallet.withdrawal.requeued': walletTxnBase.extend({
    playerId: UuidSchema.nullable(),
    reason: z.enum(WITHDRAWAL_REQUEUE_REASONS),
  }),
  'wallet.manual_adjustment.created': walletTxnBase
    .extend({
      playerId: UuidSchema.nullable(),
      adminId: UuidSchema,
      direction: z.enum(['credit', 'debit']),
      reason: z.string(),
    })
    .extend(authContextBase.shape),
  'wallet.manual_adjustment.requested': walletTxnBase
    .extend({
      playerId: UuidSchema.nullable(),
      adminId: UuidSchema,
      direction: z.enum(['credit', 'debit']),
      reason: z.string(),
      pivotAmount: MoneyAmountSchema,
      pivotCurrency: CurrencyTickerSchema,
    })
    .extend(authContextBase.shape),
  'wallet.manual_adjustment.approved': walletTxnBase
    .extend({
      playerId: UuidSchema.nullable(),
      adminId: UuidSchema,
      requestedBy: UuidSchema,
      direction: z.enum(['credit', 'debit']),
    })
    .extend(authContextBase.shape),
  'wallet.manual_adjustment.rejected': walletTxnBase
    .extend({
      playerId: UuidSchema.nullable(),
      adminId: UuidSchema,
      requestedBy: UuidSchema,
      direction: z.enum(['credit', 'debit']),
      reason: z.string(),
    })
    .extend(authContextBase.shape),
  'wallet.balance.changed': walletTxnBase.extend({
    playerId: UuidSchema.nullable(),
    type: WalletTransactionTypeSchema,
    direction: z.enum(['credit', 'debit']),
  }),
  'wallet.reconciliation.alert': z.object({
    runId: UuidSchema,
    openFindings: z.number().int().nonnegative(),
    threshold: z.number().int().nonnegative(),
    failedChecks: z.array(z.string()).optional(),
    projectionRepairsDeferred: z.number().int().nonnegative().optional(),
  }),
} as const;

export const walletTurnoverEvents = {
  'wallet.swap.completed': z.object({
    userId: UuidSchema,
    transactionId: UuidSchema,
    fromCurrency: CurrencyTickerSchema,
    fromAmount: MoneyAmountSchema,
    toCurrency: CurrencyTickerSchema,
    toAmount: MoneyAmountSchema,
  }),

  'wallet.turnover.cleared': z.object({
    userId: UuidSchema,
    clearedBy: UuidSchema,
    pivotCurrency: CurrencyTickerSchema,
    required: MoneyAmountSchema,
    progress: MoneyAmountSchema,
  }),
  'wallet.turnover.met': z.object({
    userId: UuidSchema,
    pivotCurrency: CurrencyTickerSchema,
    required: MoneyAmountSchema,
    progress: MoneyAmountSchema,
  }),
} as const;
