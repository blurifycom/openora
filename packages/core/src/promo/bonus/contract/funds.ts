import { oc, eventIterator } from '@orpc/contract';
import * as z from 'zod';
import {
  BonusGrantBucketSchema,
  BonusBetClassSchema,
  BonusRolloverBaseSchema,
  BonusExistingBalanceModeSchema,
  BonusFreeFundsOrderSchema,
  MoneyAmountSchema,
  CurrencyTickerSchema,
  TurnoverSummarySchema,
  UuidSchema,
} from '@openora/core/contracts';

const BucketListSchema = z
  .array(BonusGrantBucketSchema)
  .max(3)
  .refine((buckets) => new Set(buckets).size === buckets.length, 'a bucket is listed twice');

export const BetClassBucketsSchema = z.partialRecord(BonusBetClassSchema, BucketListSchema);

export const BonusFundSettingsSchema = z.object({
  rolloverBase: BonusRolloverBaseSchema.default('bonus'),
  existingBalance: BonusExistingBalanceModeSchema.default('free'),
  freeFundsOrder: BonusFreeFundsOrderSchema.default('first'),
  dustThresholdUsd: MoneyAmountSchema.default('0.01'),
  decimals: z.number().int().min(0).max(18).default(18),
  lockWithdrawals: z.boolean().optional(),
  betClassBuckets: BetClassBucketsSchema.optional(),
});

export const AdminPlayerFundsSchema = z.object({
  activeCurrency: CurrencyTickerSchema,
  balances: z.array(
    z.object({
      currency: CurrencyTickerSchema,
      balance: MoneyAmountSchema,
      locked: MoneyAmountSchema,
      free: MoneyAmountSchema,
      bonusLocked: MoneyAmountSchema.optional(),
    }),
  ),
  turnover: TurnoverSummarySchema.optional(),
});

export type AdminPlayerFunds = z.infer<typeof AdminPlayerFundsSchema>;

export const BonusBalanceSchema = z.object({
  currency: CurrencyTickerSchema,
  bonus: MoneyAmountSchema,
  wageringRequired: MoneyAmountSchema,
  wageringProgress: MoneyAmountSchema,
  activeGrants: z.number().int().nonnegative(),
  maxBet: MoneyAmountSchema.nullable(),
});

export type BonusBalance = z.infer<typeof BonusBalanceSchema>;

export const BonusBalanceChangeReasonSchema = z.enum([
  'granted',
  'activated',
  'completed',
  'expired',
  'forfeited',
]);

export type BonusBalanceChangeReason = z.infer<typeof BonusBalanceChangeReasonSchema>;

export const BonusBalanceUpdateSchema = z.object({
  eventId: UuidSchema,
  currency: CurrencyTickerSchema,
  reason: BonusBalanceChangeReasonSchema,
});

export type BonusBalanceUpdate = z.infer<typeof BonusBalanceUpdateSchema>;

export const fundsAdminContract = {
  funds: oc
    .route({ method: 'GET', path: '/backoffice/promo/players/{userId}/funds' })
    .input(z.object({ userId: UuidSchema }))
    .output(AdminPlayerFundsSchema),
};

export const balanceContract = {
  get: oc
    .route({ method: 'GET', path: '/promo/balance' })
    .input(z.object({ currency: CurrencyTickerSchema.optional() }))
    .output(z.array(BonusBalanceSchema)),

  stream: oc
    .route({ method: 'GET', path: '/promo/balance/stream' })
    .output(eventIterator(BonusBalanceUpdateSchema)),
};
