import { type User, resolveWalletReferenceCurrency } from '@openora/core/contracts';
import { type DrizzleDb, type DrizzleTx, moneyScaleBy } from '@openora/core/server';
import type { WalletReferenceConversion } from '../../contract/index.js';
import type { WalletTransaction } from '../../schema/index.js';
import type { WalletDeps } from './deps.js';
import { WalletReferenceRateUnavailableError } from './shared.errors.js';

export type ReferenceSnapshot = Pick<
  WalletTransaction,
  'referenceCurrency' | 'referenceAmount' | 'referenceRate' | 'referenceRateAsOf'
>;

export function toReferenceDto(row: ReferenceSnapshot): WalletReferenceConversion | null {
  if (
    row.referenceCurrency === null ||
    row.referenceAmount === null ||
    row.referenceRate === null ||
    row.referenceRateAsOf === null
  ) {
    return null;
  }
  return {
    currency: row.referenceCurrency,
    amount: row.referenceAmount,
    rate: row.referenceRate,
    rateAsOf: row.referenceRateAsOf.toISOString(),
  };
}

export async function referenceSnapshot(
  deps: Pick<WalletDeps, 'rgLimits' | 'platformConfig' | 'rates'>,
  tx: DrizzleDb | DrizzleTx,
  { userId, amount, currency }: { userId: User['id']; amount: string; currency: string },
) {
  const referenceCurrency =
    (await deps.rgLimits?.referenceCurrency(tx, userId)) ??
    resolveWalletReferenceCurrency(deps.platformConfig?.wallet);
  const quote =
    currency.toUpperCase() === referenceCurrency
      ? { rate: '1', asOf: new Date().toISOString() }
      : await deps.rates?.getRate(currency, referenceCurrency, tx);
  if (!quote) {
    throw new WalletReferenceRateUnavailableError(currency, referenceCurrency);
  }
  return {
    referenceCurrency,
    referenceAmount: moneyScaleBy(amount, quote.rate),
    referenceRate: quote.rate,
    referenceRateAsOf: new Date(quote.asOf),
  };
}

export async function toPivotAmount(
  deps: Pick<WalletDeps, 'rates'>,
  { amount, currency, pivotCurrency }: { amount: string; currency: string; pivotCurrency: string },
  tx?: DrizzleTx,
): Promise<string | null> {
  if (currency.toUpperCase() === pivotCurrency) {
    return amount;
  }
  return deps.rates ? deps.rates.convert(amount, currency, pivotCurrency, tx) : null;
}
