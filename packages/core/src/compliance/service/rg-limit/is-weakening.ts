import type { ExchangeRateReader, LimitType } from '@openora/core/contracts';
import { moneyCompare, type DrizzleDb, type DrizzleTx } from '@openora/core/server';
import type { UpsertLimitInput } from '../../contract/index.js';
import type { ResolvedLimitRow } from './rg-limit.types.js';
import { toDbCurrency } from './to-limit-dto.js';

export async function isWeakening(
  row: ResolvedLimitRow,
  next: Pick<UpsertLimitInput, 'amount' | 'minutes' | 'currency'>,
  rates: ExchangeRateReader,
  db: DrizzleDb | DrizzleTx,
): Promise<boolean> {
  if (next.amount !== null && row.amount !== null) {
    const nextCurrency = toDbCurrency(row.type as LimitType, next.currency);
    if (nextCurrency === row.currency) {
      return moneyCompare(next.amount, row.amount) > 0;
    }
    const converted = await rates.convert(next.amount, nextCurrency, row.currency, db);
    if (converted === null) {
      return true;
    }
    return moneyCompare(converted, row.amount) > 0;
  }
  if (next.minutes !== null && row.minutes !== null) {
    return next.minutes > row.minutes;
  }
  return true;
}
