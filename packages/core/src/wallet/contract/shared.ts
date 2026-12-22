import * as z from 'zod';
import {
  MoneyAmountSchema,
  CurrencyTickerSchema,
  CurrencyTickerInputSchema,
  WalletNetworkSchema,
  UuidSchema,
  WalletTransactionTypeSchema,
  WalletTransactionStatusSchema,
  TimestampSchema,
  WagerProductSchema,
} from '@openora/core/contracts';

export const PositiveWalletAmountSchema = MoneyAmountSchema.refine((v) => Number(v) > 0, {
  message: 'must be greater than zero',
});

export const WalletCurrencyCodeSchema = CurrencyTickerSchema;

export const WalletCurrencyInputSchema = CurrencyTickerInputSchema;

export const WalletNetworkInputSchema = WalletNetworkSchema.transform((n) => n.toUpperCase());

export const WalletAddressInputSchema = z.string().trim().min(8).max(128);

export const MANUAL_ADJUSTMENT_DIRECTIONS = ['credit', 'debit'] as const;

export const ManualAdjustmentDirectionSchema = z.enum(MANUAL_ADJUSTMENT_DIRECTIONS);

export type ManualAdjustmentDirection = z.infer<typeof ManualAdjustmentDirectionSchema>;

export const WalletTransactionSchema = z.object({
  id: UuidSchema,
  type: WalletTransactionTypeSchema,
  amount: MoneyAmountSchema,
  currency: WalletCurrencyCodeSchema,
  network: WalletNetworkSchema.nullable(),
  status: WalletTransactionStatusSchema,
  direction: ManualAdjustmentDirectionSchema.nullable(),
  fee: MoneyAmountSchema.nullable(),
  createdAt: TimestampSchema,
  reviewReason: z.string().nullable(),
  product: WagerProductSchema.nullable(),
});

export const WalletReferenceConversionSchema = z.object({
  currency: WalletCurrencyCodeSchema,
  amount: MoneyAmountSchema,
  rate: MoneyAmountSchema,
  rateAsOf: TimestampSchema,
});

export type WalletReferenceConversion = z.infer<typeof WalletReferenceConversionSchema>;

export const AdminWalletTransactionSchema = WalletTransactionSchema.extend({
  reviewedBy: UuidSchema.nullable(),
  reviewedByName: z.string().nullable(),
  reviewedAt: TimestampSchema.nullable(),
  balanceAfter: MoneyAmountSchema.nullable(),
  reference: WalletReferenceConversionSchema.nullable(),
  claimId: UuidSchema.nullable(),
});

export type AdminWalletTransaction = z.infer<typeof AdminWalletTransactionSchema>;

export const DestinationTagInputSchema = z.string().trim().min(1).max(64);

export const TransactionResultSchema = z.object({
  transactionId: UuidSchema,
  status: WalletTransactionStatusSchema,
});

export type TransactionResult = z.infer<typeof TransactionResultSchema>;

export const PaymentWebhookInputSchema = z.record(z.string(), z.unknown());

export const PaymentWebhookOutputSchema = z.object({ ok: z.literal(true) });

export const PaymentWebhookProviderInputSchema = z
  .object({ provider: z.string().min(1) })
  .catchall(z.unknown());

export const JobRunResultSchema = z.object({ runId: UuidSchema });
