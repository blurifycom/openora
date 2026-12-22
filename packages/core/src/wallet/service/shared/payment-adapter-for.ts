import { and, eq } from 'drizzle-orm';
import {
  type WalletRail,
  railFor as sharedRailFor,
  DEFAULT_PAYMENT_PROVIDER,
} from '@openora/core/contracts';
import { walletAsset } from '../../schema/index.js';
import type { WalletDeps } from './deps.js';
import { WalletAssetUnknownProviderError } from './shared.errors.js';

export const railFor: (currency: string, cryptoCurrencies?: readonly string[]) => WalletRail =
  sharedRailFor;

export function resolveRail(deps: WalletDeps, currency: string): WalletRail {
  return railFor(currency, deps.platformConfig?.wallet?.cryptoCurrencies);
}

export async function providerNameFor(
  deps: Pick<WalletDeps, 'drizzle'>,
  currency: string,
  network: string | null,
): Promise<string> {
  if (network === null) {
    return DEFAULT_PAYMENT_PROVIDER;
  }
  const [row] = await deps.drizzle.db
    .select({ providerName: walletAsset.providerName })
    .from(walletAsset)
    .where(and(eq(walletAsset.currency, currency), eq(walletAsset.network, network)));
  return row?.providerName ?? DEFAULT_PAYMENT_PROVIDER;
}

export async function paymentAdapterFor(
  deps: WalletDeps,
  currency: string,
  network: string | null,
) {
  const providerName = await providerNameFor(deps, currency, network);
  if (providerName === DEFAULT_PAYMENT_PROVIDER) {
    return { providerName, adapter: deps.payment };
  }
  const adapter = deps.paymentProviders.get(providerName)?.adapter;
  if (!adapter) {
    throw new WalletAssetUnknownProviderError();
  }
  return { providerName, adapter };
}
