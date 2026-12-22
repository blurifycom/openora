import type { ExchangeRateReader } from '@openora/core/contracts';
import { moneyAdd } from '@openora/core/server';
import type { RakebackCurrencyAmount, RakebackLiability } from '../../contract/index.js';
import type { Db } from './rakeback.types.js';

export async function priceRakeback(
  db: Db,
  rates: ExchangeRateReader,
  referenceCurrency: string,
  amounts: readonly RakebackCurrencyAmount[],
): Promise<RakebackLiability> {
  let referenceTotal = '0';
  const unclaimed = [];
  for (const { currency, amount } of amounts) {
    const referenceAmount =
      currency === referenceCurrency
        ? amount
        : await rates.convert(amount, currency, referenceCurrency, db);
    if (referenceAmount !== null) {
      referenceTotal = moneyAdd(referenceTotal, referenceAmount);
    }
    unclaimed.push({ currency, amount, referenceAmount });
  }
  return { unclaimed, referenceCurrency, referenceTotal };
}
