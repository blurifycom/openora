import { AmbiguousNetworkError, UnsupportedNetworkError } from '../shared/shared.errors.js';
import { WithdrawalDisabledError } from './withdrawal.errors.js';

export type WithdrawalAsset = {
  network: string;
  minWithdrawal: string;
  withdrawalFee?: string;
  withdrawalEnabled: boolean;
};

export function resolveWithdrawalNetwork(
  assets: readonly WithdrawalAsset[],
  currency: string,
  network?: string,
): string | null {
  if (assets.length === 0) {
    return network?.toUpperCase() ?? null;
  }
  const payable = assets.filter((asset) => asset.withdrawalEnabled);
  const [only, ...rest] = payable;
  if (!only) {
    throw new WithdrawalDisabledError(currency);
  }
  if (network === undefined) {
    if (rest.length > 0) {
      throw new AmbiguousNetworkError(currency, payable.map((asset) => asset.network).join(', '));
    }
    return only.network.toUpperCase();
  }
  const wanted = network.toUpperCase();
  if (!payable.some((asset) => asset.network.toUpperCase() === wanted)) {
    throw new UnsupportedNetworkError(currency, wanted);
  }
  return wanted;
}
