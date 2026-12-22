import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  CurrencyTickerInputSchema,
  UuidSchema,
  OnRampStatusSchema,
  MoneyAmountSchema,
  CurrencyTickerSchema,
  WalletNetworkSchema,
  OnRampOptionsSchema,
  OnRampQuoteSchema,
} from '@openora/core/contracts';
import {
  PositiveWalletAmountSchema,
  WalletCurrencyInputSchema,
  WalletNetworkInputSchema,
  WalletCurrencyCodeSchema,
  PaymentWebhookInputSchema,
  PaymentWebhookOutputSchema,
} from './shared.js';

export const OnRampQuoteInputSchema = z.object({
  fiatCurrency: CurrencyTickerInputSchema,
  fiatAmount: PositiveWalletAmountSchema,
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

export const onRampContract = {
  onRamp: {
    options: oc
      .route({
        method: 'GET',
        path: '/wallet/on-ramp/options',
        summary: 'List on-ramp fiats and assets',
      })
      .output(OnRampOptionsSchema),

    quote: oc
      .route({ method: 'POST', path: '/wallet/on-ramp/quote', summary: 'Price a crypto purchase' })
      .input(OnRampQuoteInputSchema)
      .output(z.array(OnRampQuoteSchema)),

    checkout: oc
      .route({
        method: 'POST',
        path: '/wallet/on-ramp/checkout',
        summary: 'Open a crypto purchase',
      })
      .input(OnRampCheckoutInputSchema)
      .output(OnRampCheckoutSchema),

    order: oc
      .route({
        method: 'GET',
        path: '/wallet/on-ramp/orders/{purchaseId}',
        summary: 'Read a crypto purchase status',
      })
      .input(OnRampOrderInputSchema)
      .output(OnRampOrderSchema),

    webhook: oc
      .route({ method: 'POST', path: '/wallet/on-ramp/webhook' })
      .input(PaymentWebhookInputSchema)
      .output(PaymentWebhookOutputSchema),
  },
};
