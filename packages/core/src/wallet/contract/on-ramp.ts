import * as z from 'zod';
import {
  CurrencyTickerInputSchema,
  UuidSchema,
  OnRampStatusSchema,
  MoneyAmountSchema,
  CurrencyTickerSchema,
  WalletNetworkSchema,
} from '@openora/core/contracts';
import {
  PositiveMoneyAmountSchema,
  WalletCurrencyInputSchema,
  WalletNetworkInputSchema,
  WalletCurrencyCodeSchema,
} from './shared.js';

export const OnRampQuoteInputSchema = z.object({
  fiatCurrency: CurrencyTickerInputSchema,
  fiatAmount: PositiveMoneyAmountSchema,
  currency: WalletCurrencyInputSchema,
  network: WalletNetworkInputSchema,
});

export const OnRampCheckoutInputSchema = OnRampQuoteInputSchema.extend({
  idempotencyKey: UuidSchema,
  acknowledged: z.literal(true),
});

export const OnRampCheckoutSchema = z.object({
  purchaseId: UuidSchema,
  checkoutUrl: z.url({ protocol: /^https$/ }),
});

export type OnRampCheckoutResponse = z.infer<typeof OnRampCheckoutSchema>;

export const OnRampOrderInputSchema = z.object({ purchaseId: UuidSchema });

export const OnRampOrderSchema = z.object({
  purchaseId: UuidSchema,
  status: OnRampStatusSchema,
  fiatAmount: MoneyAmountSchema,
  fiatCurrency: CurrencyTickerSchema,
  currency: WalletCurrencyCodeSchema,
  network: WalletNetworkSchema,
});

export type OnRampOrder = z.infer<typeof OnRampOrderSchema>;
