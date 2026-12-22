import { RgLimitCurrencyUnresolvedError } from './rg-limit.errors.js';
import type { LimitRow, ResolvedLimitRow } from './rg-limit.types.js';

export function requireLimitCurrency(row: LimitRow): ResolvedLimitRow {
  if (row.currency === null) {
    throw new RgLimitCurrencyUnresolvedError(row.userId);
  }
  return { ...row, currency: row.currency };
}
