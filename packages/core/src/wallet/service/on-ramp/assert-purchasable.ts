import { OnRampRefusedError, OnRampVendorUnavailableError } from '@openora/core/contracts';
import { moneyCompare, isPositiveMoney } from '@openora/core/server';
import { listEnabledWalletAssets } from '../asset/list-wallet-assets.js';
import { assertDepositAllowed } from '../deposit/assert-depositable.js';
import { DepositDisabledError } from '../deposit/deposit.errors.js';
import { type OnRampDeps, type OnRampPurchase, assetKey } from './deps.js';
import { fetchQuotes } from './fetch-quotes.js';
import { vendorOptions } from './get-on-ramp-options.js';

export async function assertPurchasable(
  deps: OnRampDeps,
  purchase: OnRampPurchase,
  country: string | null,
) {
  const { fiatCurrency, fiatAmount, currency, network } = purchase;
  const [options, assets] = await Promise.all([
    vendorOptions(deps, country),
    listEnabledWalletAssets(deps.wallet),
  ]);
  const fiat = options.fiats.find((option) => option.code.toUpperCase() === fiatCurrency);
  if (!fiat) {
    throw new OnRampRefusedError({ reason: 'fiat_unsupported' });
  }
  if (moneyCompare(fiatAmount, fiat.minAmount) < 0) {
    throw new OnRampRefusedError({
      reason: 'below_minimum',
      fiatCurrency,
      minAmount: fiat.minAmount,
    });
  }
  if (fiat.maxAmount !== undefined && moneyCompare(fiatAmount, fiat.maxAmount) > 0) {
    throw new OnRampRefusedError({
      reason: 'above_maximum',
      fiatCurrency,
      maxAmount: fiat.maxAmount,
    });
  }
  const currencyAssets = assets.filter((asset) => asset.currency === currency);
  assertDepositAllowed(currencyAssets, currency, network);
  const wanted = assetKey(currency, network);
  if (!options.assets.some((offered) => assetKey(offered.currency, offered.network) === wanted)) {
    throw new DepositDisabledError(currency, network.toUpperCase());
  }
  return currencyAssets;
}

export async function assertAboveDepositMinimum(
  deps: OnRampDeps,
  purchase: OnRampPurchase,
  assets: readonly { network: string; minDeposit: string }[],
  country: string | null,
) {
  const asset = assets.find(
    (candidate) => candidate.network.toUpperCase() === purchase.network.toUpperCase(),
  );
  if (!asset || !isPositiveMoney(asset.minDeposit)) {
    return;
  }
  const [best] = await fetchQuotes(deps, purchase, country);
  if (!best) {
    throw new OnRampVendorUnavailableError();
  }
  if (moneyCompare(best.cryptoAmount, asset.minDeposit) < 0) {
    throw new OnRampRefusedError({
      reason: 'below_deposit_minimum',
      currency: purchase.currency,
      network: asset.network,
      minDeposit: asset.minDeposit,
    });
  }
}
