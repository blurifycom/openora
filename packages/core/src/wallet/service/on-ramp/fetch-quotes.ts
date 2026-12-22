import {
  type OnRampQuote,
  OnRampQuoteSchema,
  OnRampVendorUnavailableError,
} from '@openora/core/contracts';
import { isPositiveMoney, moneyCompare } from '@openora/core/server';
import { type OnRampDeps, type OnRampPurchase, assetKey } from './deps.js';

export async function fetchQuotes(
  deps: OnRampDeps,
  { userId, fiatCurrency, fiatAmount, currency, network }: OnRampPurchase,
  country: string | null,
): Promise<OnRampQuote[]> {
  const parsed = OnRampQuoteSchema.array().safeParse(
    await deps.adapter.getQuotes({
      userId,
      fiatCurrency,
      fiatAmount,
      currency,
      network,
      country,
    }),
  );
  if (!parsed.success) {
    throw new OnRampVendorUnavailableError({ cause: parsed.error });
  }
  const wanted = assetKey(currency, network);
  return parsed.data.filter(
    (quote) =>
      isPositiveMoney(quote.cryptoAmount) &&
      quote.fiatCurrency.toUpperCase() === fiatCurrency.toUpperCase() &&
      moneyCompare(quote.fiatAmount, fiatAmount) === 0 &&
      assetKey(quote.currency, quote.network) === wanted,
  );
}
