import * as z from 'zod';
import { UuidSchema, MoneyAmountSchema, TimestampSchema } from '@openora/core/contracts';
import {
  ManualAdjustmentDirectionSchema,
  WalletCurrencyInputSchema,
  PositiveMoneyAmountSchema,
  WalletCurrencyCodeSchema,
} from './shared.js';

export const ManualWalletAdjustmentInputSchema = z.object({
  userId: UuidSchema,
  direction: ManualAdjustmentDirectionSchema,
  currency: WalletCurrencyInputSchema,
  amount: PositiveMoneyAmountSchema,
  reason: z.string().trim().min(1),
  idempotencyKey: UuidSchema,
});

export type ManualWalletAdjustmentInput = z.infer<typeof ManualWalletAdjustmentInputSchema>;

export const ManualAdjustmentDecisionInputSchema = z.object({ transactionId: UuidSchema });

export const ManualAdjustmentRejectionInputSchema = ManualAdjustmentDecisionInputSchema.extend({
  reason: z.string().trim().min(1),
});

export const PendingManualAdjustmentSchema = z.object({
  transactionId: UuidSchema,
  userId: UuidSchema,
  playerId: UuidSchema.nullable(),
  direction: ManualAdjustmentDirectionSchema,
  amount: MoneyAmountSchema,
  currency: WalletCurrencyCodeSchema,
  pivotAmount: MoneyAmountSchema.nullable(),
  pivotCurrency: WalletCurrencyCodeSchema,
  reason: z.string().nullable(),
  requestedBy: UuidSchema.nullable(),
  createdAt: TimestampSchema,
});

export type PendingManualAdjustment = z.infer<typeof PendingManualAdjustmentSchema>;
