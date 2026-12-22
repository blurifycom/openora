import { oc } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema, MoneyAmountSchema, TimestampSchema } from '@openora/core/contracts';
import {
  ManualAdjustmentDirectionSchema,
  WalletCurrencyInputSchema,
  PositiveWalletAmountSchema,
  WalletCurrencyCodeSchema,
  TransactionResultSchema,
} from './shared.js';
import { PageQuerySchema, paginated } from '@openora/core/contracts/kit';

export const ManualWalletAdjustmentInputSchema = z.object({
  userId: UuidSchema,
  direction: ManualAdjustmentDirectionSchema,
  currency: WalletCurrencyInputSchema,
  amount: PositiveWalletAmountSchema,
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

export const adjustmentContract = {
  manualAdjustment: oc
    .route({ method: 'POST', path: '/wallet/manual-adjustments' })
    .input(ManualWalletAdjustmentInputSchema)
    .output(TransactionResultSchema),

  manualAdjustments: {
    listPending: oc
      .route({ method: 'GET', path: '/wallet/manual-adjustments/pending' })
      .input(PageQuerySchema)
      .output(paginated(PendingManualAdjustmentSchema)),

    approve: oc
      .route({ method: 'POST', path: '/wallet/manual-adjustments/{transactionId}/approve' })
      .input(ManualAdjustmentDecisionInputSchema)
      .output(TransactionResultSchema),

    reject: oc
      .route({ method: 'POST', path: '/wallet/manual-adjustments/{transactionId}/reject' })
      .input(ManualAdjustmentRejectionInputSchema)
      .output(TransactionResultSchema),
  },
};
