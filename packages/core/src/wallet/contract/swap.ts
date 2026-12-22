import * as z from 'zod';
import {
  MoneyAmountSchema,
  TimestampSchema,
  UuidSchema,
  WalletTransactionStatusSchema,
} from '@openora/core/contracts';
import {
  WalletCurrencyInputSchema,
  PositiveMoneyAmountSchema,
  WalletCurrencyCodeSchema,
} from './shared.js';

const SwapQuoteIdSchema = z.string().trim().min(1).max(128);

export const SwapQuoteInputSchema = z.object({
  fromCurrency: WalletCurrencyInputSchema,
  toCurrency: WalletCurrencyInputSchema,
  fromAmount: PositiveMoneyAmountSchema,
});

export const SwapQuoteSchema = z.object({
  quoteId: SwapQuoteIdSchema,
  fromCurrency: WalletCurrencyCodeSchema,
  toCurrency: WalletCurrencyCodeSchema,
  fromAmount: MoneyAmountSchema,
  toAmount: MoneyAmountSchema,
  rate: MoneyAmountSchema,
  fee: MoneyAmountSchema,
  feeCurrency: WalletCurrencyCodeSchema,
  asOf: TimestampSchema,
  expiresAt: TimestampSchema,
});

export const SwapInputSchema = SwapQuoteInputSchema.extend({
  quoteId: SwapQuoteIdSchema.optional(),
  idempotencyKey: UuidSchema,
});

export const SwapResultSchema = z.object({
  transactionId: UuidSchema,
  status: WalletTransactionStatusSchema,
  toAmount: MoneyAmountSchema.nullable(),
});
