import type { ExchangeRateReader } from '@openora/core/contracts';
import { moneyAdd, mapConcurrent } from '@openora/core/server';
import type { RakebackCurrencyAmount, RakebackLiability } from '../../contract/index.js';
import type { Db } from './rakeback.types.js';

export async function priceRakeback(
  db: Db,
  rates: ExchangeRateReader,
  referenceCurrency: string,
  amounts: readonly RakebackCurrencyAmount[],
): Promise<RakebackLiability> {
  const unclaimed = await mapConcurrent(amounts, 1, async ({ currency, amount }) => ({
    currency,
    amount,
    referenceAmount:
      currency === referenceCurrency
        ? amount
        : await rates.convert(amount, currency, referenceCurrency, db),
  }));
  const referenceTotal = unclaimed.reduce(
    (total, { referenceAmount }) =>
      referenceAmount === null ? total : moneyAdd(total, referenceAmount),
    '0',
  );
  return { unclaimed, referenceCurrency, referenceTotal };
}
