import * as z from 'zod';
import {
  MoneyAmountSchema,
  MONEY_PRECISION,
  MONEY_SCALE,
  WalletNetworkSchema,
  UuidSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import {
  WalletCurrencyCodeSchema,
  WalletCurrencyInputSchema,
  WalletNetworkInputSchema,
} from './shared.js';

const WalletAssetAmountSchema = MoneyAmountSchema.refine(
  (v) => (v.split('.').at(0) ?? '').length <= MONEY_PRECISION - MONEY_SCALE,
  { message: `must have at most ${MONEY_PRECISION - MONEY_SCALE} integer digits` },
);

export const PublicWalletAssetSchema = z.object({
  currency: WalletCurrencyCodeSchema,
  network: WalletNetworkSchema,
  minDeposit: MoneyAmountSchema,
  minWithdrawal: MoneyAmountSchema,
  withdrawalFee: MoneyAmountSchema,
  depositEnabled: z.boolean(),
  withdrawalEnabled: z.boolean(),
});

export type PublicWalletAsset = z.infer<typeof PublicWalletAssetSchema>;

export const WalletAssetSchema = PublicWalletAssetSchema.extend({
  id: UuidSchema,
  providerAssetId: z.string(),
  providerName: z.string().nullable(),
  sweepDustThreshold: MoneyAmountSchema.nullable(),
  sweepFeeCeiling: MoneyAmountSchema.nullable(),
  poolLiquidityFloor: MoneyAmountSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type WalletAsset = z.infer<typeof WalletAssetSchema>;

export const WalletAssetKeySchema = z.object({
  currency: WalletCurrencyInputSchema,
  network: WalletNetworkInputSchema,
});

export const CreateWalletAssetInputSchema = z.object({
  currency: WalletCurrencyInputSchema,
  network: WalletNetworkInputSchema,
  providerAssetId: z.string().trim().min(1),
  minDeposit: WalletAssetAmountSchema,
  minWithdrawal: WalletAssetAmountSchema,
  withdrawalFee: WalletAssetAmountSchema,
  depositEnabled: z.boolean().default(true),
  withdrawalEnabled: z.boolean().default(true),
  providerName: z.string().trim().min(1).optional(),
  sweepDustThreshold: WalletAssetAmountSchema.optional(),
  sweepFeeCeiling: WalletAssetAmountSchema.optional(),
  poolLiquidityFloor: WalletAssetAmountSchema.optional(),
});

export type CreateWalletAssetInput = z.infer<typeof CreateWalletAssetInputSchema>;

export const UpdateWalletAssetInputSchema = WalletAssetKeySchema.extend({
  providerAssetId: z.string().trim().min(1).optional(),
  minDeposit: WalletAssetAmountSchema.optional(),
  minWithdrawal: WalletAssetAmountSchema.optional(),
  withdrawalFee: WalletAssetAmountSchema.optional(),
  depositEnabled: z.boolean().optional(),
  withdrawalEnabled: z.boolean().optional(),
  sweepDustThreshold: WalletAssetAmountSchema.optional(),
  sweepFeeCeiling: WalletAssetAmountSchema.optional(),
  poolLiquidityFloor: WalletAssetAmountSchema.optional(),
});

export type UpdateWalletAssetInput = z.infer<typeof UpdateWalletAssetInputSchema>;
