import { oc } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema, WalletNetworkSchema } from '@openora/core/contracts';
import {
  PositiveWalletAmountSchema,
  WalletCurrencyInputSchema,
  WalletNetworkInputSchema,
  WalletCurrencyCodeSchema,
  TransactionResultSchema,
  PaymentWebhookInputSchema,
  PaymentWebhookOutputSchema,
  PaymentWebhookProviderInputSchema,
} from './shared.js';

export const DepositInputSchema = z.object({
  amount: PositiveWalletAmountSchema,
  currency: WalletCurrencyInputSchema,
  provider: z.string().optional(),
  idempotencyKey: UuidSchema,
});

export const DepositAddressInputSchema = z.object({
  currency: WalletCurrencyInputSchema,
  network: WalletNetworkInputSchema.optional(),
});

export const DepositAddressSchema = z.object({
  address: z.string(),
  currency: WalletCurrencyCodeSchema,
  network: WalletNetworkSchema.optional(),
  tag: z.string().optional(),
});

export const depositContract = {
  deposit: oc
    .route({ method: 'POST', path: '/wallet/deposit' })
    .input(DepositInputSchema)
    .output(TransactionResultSchema),

  deposits: {
    getAddress: oc
      .route({ method: 'POST', path: '/wallet/deposits/address' })
      .input(DepositAddressInputSchema)
      .output(DepositAddressSchema),
  },

  webhook: oc
    .route({ method: 'POST', path: '/wallet/webhook' })
    .input(PaymentWebhookInputSchema)
    .output(PaymentWebhookOutputSchema),

  webhookForProvider: oc
    .route({ method: 'POST', path: '/wallet/webhook/{provider}' })
    .input(PaymentWebhookProviderInputSchema)
    .output(PaymentWebhookOutputSchema),
};
