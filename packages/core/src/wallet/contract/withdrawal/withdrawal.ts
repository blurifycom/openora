import { oc } from '@orpc/contract';
import * as z from 'zod';
import { UuidSchema, WithdrawalPinSchema } from '@openora/core/contracts';
import { isWalletAddressValidForNetwork } from '../address-book/address-validation.js';
import {
  PositiveWalletAmountSchema,
  WalletCurrencyInputSchema,
  WalletNetworkInputSchema,
  WalletAddressInputSchema,
  DestinationTagInputSchema,
  TransactionResultSchema,
} from '../shared.js';

export const WITHDRAWAL_AVAILABILITIES = ['open', 'locked', 'verification_required'] as const;

export const WithdrawalAvailabilitySchema = z.object({
  status: z.enum(WITHDRAWAL_AVAILABILITIES),
});

export type WithdrawalAvailability = z.infer<typeof WithdrawalAvailabilitySchema>;

const MAX_ACKNOWLEDGED_BONUS_GRANTS = 500;

export const WithdrawInputSchema = z
  .object({
    amount: PositiveWalletAmountSchema,
    currency: WalletCurrencyInputSchema,
    network: WalletNetworkInputSchema.optional(),
    provider: z.string().optional(),
    idempotencyKey: UuidSchema,
    destinationAddress: WalletAddressInputSchema.optional(),
    destinationTag: DestinationTagInputSchema.optional(),
    withdrawalPin: WithdrawalPinSchema.optional(),
    acknowledgedBonusGrantIds: z.array(UuidSchema).max(MAX_ACKNOWLEDGED_BONUS_GRANTS).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.network &&
      data.destinationAddress &&
      !isWalletAddressValidForNetwork(data.destinationAddress, data.network)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: `not a valid ${data.network} address`,
        path: ['destinationAddress'],
      });
    }
  });

export const withdrawalContract = {
  getWithdrawalAvailability: oc
    .route({ method: 'GET', path: '/wallet/withdrawal-availability' })
    .output(WithdrawalAvailabilitySchema),

  withdraw: oc
    .route({ method: 'POST', path: '/wallet/withdraw' })
    .input(WithdrawInputSchema)
    .output(TransactionResultSchema),
};
