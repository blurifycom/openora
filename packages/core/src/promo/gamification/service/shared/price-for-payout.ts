import type { ExchangeRateReader } from '@openora/core/contracts';
import { PayoutRateUnavailableError } from './shared.errors.js';

export async function priceForPayout(
  tx: unknown,
  rates: ExchangeRateReader,
  amount: string,
  currency: string,
  payoutCurrency: string,
): Promise<{ amount: string; currency: string }> {
  if (currency === payoutCurrency) {
    return { amount, currency };
  }
  const converted = await rates.convert(amount, currency, payoutCurrency, tx);
  if (converted === null) {
    throw new PayoutRateUnavailableError(currency, payoutCurrency);
  }
  return { amount: converted, currency: payoutCurrency };
}
