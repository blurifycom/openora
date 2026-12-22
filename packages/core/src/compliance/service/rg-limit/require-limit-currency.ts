import { RgLimitCurrencyUnresolvedError } from './rg-limit.errors.js';
import type { UserLimit } from '../../schema/index.js';
import type { ResolvedLimitRow } from './rg-limit.types.js';

export function requireLimitCurrency(row: UserLimit): ResolvedLimitRow {
  if (row.currency === null) {
    throw new RgLimitCurrencyUnresolvedError(row.userId);
  }
  return { ...row, currency: row.currency };
}
