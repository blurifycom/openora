import { moneyCompare, MONEY_ZERO } from '@openora/core/server';
import type { WithdrawalAsset } from './resolve-withdrawal-network.js';
import {
  BelowMinimumWithdrawalError,
  WithdrawalAmountNotAboveFeeError,
  WithdrawalPrecisionError,
} from './withdrawal.errors.js';

export function assertAboveMinimumWithdrawal(
  assets: readonly WithdrawalAsset[],
  amount: string,
  currency: string,
  network: string | null,
): void {
  const asset = payableAsset(assets, network);
  if (asset && moneyCompare(amount, asset.minWithdrawal) < 0) {
    throw new BelowMinimumWithdrawalError(amount, asset.minWithdrawal, currency, asset.network);
  }
}

function payableAsset(assets: readonly WithdrawalAsset[], network: string | null) {
  return assets.find(
    (candidate) => candidate.withdrawalEnabled && candidate.network.toUpperCase() === network,
  );
}

export function withdrawalFeeFor(
  assets: readonly WithdrawalAsset[],
  amount: string,
  currency: string,
  network: string | null,
): string | null {
  const fee = payableAsset(assets, network)?.withdrawalFee;
  if (fee === undefined || moneyCompare(fee, MONEY_ZERO) <= 0) {
    return null;
  }
  if (moneyCompare(amount, fee) <= 0) {
    throw new WithdrawalAmountNotAboveFeeError(amount, fee, currency);
  }
  return fee;
}

export function assertPayablePrecision(
  decimals: number | null,
  amounts: readonly (string | null)[],
  currency: string,
  network: string,
): void {
  if (decimals === null) {
    return;
  }
  for (const amount of amounts) {
    const fraction = amount?.split('.')[1]?.replace(/0+$/, '') ?? '';
    if (amount !== null && fraction.length > decimals) {
      throw new WithdrawalPrecisionError(amount, currency, network, decimals);
    }
  }
}
