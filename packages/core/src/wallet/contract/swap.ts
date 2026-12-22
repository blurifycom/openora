import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  MoneyAmountSchema,
  TimestampSchema,
  UuidSchema,
  WalletTransactionStatusSchema,
} from '@openora/core/contracts';
import {
  WalletCurrencyInputSchema,
  PositiveWalletAmountSchema,
  WalletCurrencyCodeSchema,
  PaymentWebhookInputSchema,
  PaymentWebhookOutputSchema,
} from './shared.js';

const SwapQuoteIdSchema = z.string().trim().min(1).max(128);

export const SwapQuoteInputSchema = z.object({
  fromCurrency: WalletCurrencyInputSchema,
  toCurrency: WalletCurrencyInputSchema,
  fromAmount: PositiveWalletAmountSchema,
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

export const swapContract = {
  swap: {
    quote: oc
      .route({ method: 'POST', path: '/wallet/swap/quote', summary: 'Price a currency swap' })
      .input(SwapQuoteInputSchema)
      .output(SwapQuoteSchema),

    execute: oc
      .route({ method: 'POST', path: '/wallet/swap', summary: 'Swap between own balances' })
      .input(SwapInputSchema)
      .output(SwapResultSchema),

    webhook: oc
      .route({ method: 'POST', path: '/wallet/swap/webhook' })
      .input(PaymentWebhookInputSchema)
      .output(PaymentWebhookOutputSchema),
  },
};
