import type { WalletDeps } from '../shared/deps.js';
import { WalletAssetUnknownProviderError } from '../shared/shared.errors.js';
import { WalletAssetUnsupportedError } from './asset.errors.js';

export function assertAdapterSupports(
  deps: WalletDeps,
  currency: string,
  network: string,
  providerName?: string,
) {
  const adapter =
    (providerName ? deps.paymentProviders.get(providerName)?.adapter : undefined) ?? deps.payment;
  if (adapter.supportsAsset && !adapter.supportsAsset(currency, network)) {
    throw new WalletAssetUnsupportedError();
  }
}

export function assertProviderNameValid(deps: WalletDeps, providerName: string | undefined) {
  if (providerName !== undefined && !deps.paymentProviders.names().includes(providerName)) {
    throw new WalletAssetUnknownProviderError();
  }
}
