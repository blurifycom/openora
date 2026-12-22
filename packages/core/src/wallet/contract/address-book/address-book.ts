import * as z from 'zod';
import {
  UuidSchema,
  WalletNetworkSchema,
  TimestampSchema,
  TotpStepUpCodeSchema,
} from '@openora/core/contracts';
import {
  WalletCurrencyCodeSchema,
  WalletCurrencyInputSchema,
  WalletNetworkInputSchema,
  WalletAddressInputSchema,
  DestinationTagInputSchema,
} from '../shared.js';
import { isWalletAddressValidForNetwork } from './address-validation.js';

export const WithdrawalAddressSchema = z.object({
  id: UuidSchema,
  label: z.string(),
  currency: WalletCurrencyCodeSchema,
  network: WalletNetworkSchema,
  address: z.string(),
  destinationTag: z.string().nullable(),
  createdAt: TimestampSchema,
  usableFrom: TimestampSchema,
});

export type WithdrawalAddress = z.infer<typeof WithdrawalAddressSchema>;

const CreateWithdrawalAddressFields = {
  label: z.string().trim().min(1).max(50),
  currency: WalletCurrencyInputSchema,
  network: WalletNetworkInputSchema,
  address: WalletAddressInputSchema,
  destinationTag: DestinationTagInputSchema.optional(),
};

const refineWithdrawalAddress = (
  data: { address: string; network: string },
  ctx: z.core.$RefinementCtx,
) => {
  if (!isWalletAddressValidForNetwork(data.address, data.network)) {
    ctx.addIssue({
      code: 'custom',
      message: `not a valid ${data.network} address`,
      path: ['address'],
    });
  }
};

export const CreateWithdrawalAddressInputSchema = z
  .object(CreateWithdrawalAddressFields)
  .superRefine(refineWithdrawalAddress);

export const CreateWithdrawalAddressRequestSchema = z
  .object({
    ...CreateWithdrawalAddressFields,
    currentPassword: z.string().min(8),
    totpCode: TotpStepUpCodeSchema.optional(),
  })
  .superRefine(refineWithdrawalAddress);

export type CreateWithdrawalAddressRequest = z.infer<typeof CreateWithdrawalAddressRequestSchema>;

export type CreateWithdrawalAddressInput = z.infer<typeof CreateWithdrawalAddressInputSchema>;

export const ListWithdrawalAddressesInputSchema = z.object({
  currency: WalletCurrencyInputSchema.optional(),
});

export const WithdrawalAddressKeySchema = z.object({ id: UuidSchema });
