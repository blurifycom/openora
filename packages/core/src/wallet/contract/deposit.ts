import * as z from 'zod';
import { UuidSchema, WalletNetworkSchema } from '@openora/core/contracts';
import {
  PositiveMoneyAmountSchema,
  WalletCurrencyInputSchema,
  WalletNetworkInputSchema,
  WalletCurrencyCodeSchema,
} from './shared.js';

export const DepositInputSchema = z.object({
  amount: PositiveMoneyAmountSchema,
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
