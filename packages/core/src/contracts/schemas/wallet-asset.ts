import * as z from 'zod';

export const WALLET_ADDRESS_FORMATS = [
  'evm',
  'tron',
  'solana',
  'xrp',
  'bitcoin',
  'bitcoin_cash',
  'litecoin',
  'dogecoin',
] as const;
export const WalletAddressFormatSchema = z.enum(WALLET_ADDRESS_FORMATS);
export type WalletAddressFormat = z.infer<typeof WalletAddressFormatSchema>;

export const MAX_ASSET_DECIMALS = 255;
export const WalletAssetDecimalsSchema = z.int().min(0).max(MAX_ASSET_DECIMALS);

export const WalletNetworkLabelSchema = z.string().trim().min(1).max(64);

const AssetCodeSchema = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .transform((code) => code.toUpperCase());
const ProviderReferenceSchema = z.string().trim().min(1).max(256);

export const PaymentAssetDescriptionSchema = z.object({
  currency: AssetCodeSchema,
  network: AssetCodeSchema,
  decimals: WalletAssetDecimalsSchema,
  networkLabel: WalletNetworkLabelSchema,
  addressFormat: WalletAddressFormatSchema,
  nativeCurrency: AssetCodeSchema.nullable(),
  nativeProviderAssetId: ProviderReferenceSchema.nullable(),
  contractAddress: ProviderReferenceSchema.nullable(),
});
export type PaymentAssetDescription = z.infer<typeof PaymentAssetDescriptionSchema>;
