import type { LimitType } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import { SESSION_LIMIT_CURRENCY, userLimit } from '../../schema/index.js';
import type { UserLimit } from '../../schema/index.js';

export function toDbCurrency(type: LimitType, currency: string | null): string {
  return type === 'session' ? SESSION_LIMIT_CURRENCY : (currency as string);
}

export function toWireCurrency(type: LimitType, currency: string | null): string | null {
  return type === 'session' ? null : currency;
}

export function limitChangeCurrencies(
  row: Pick<UserLimit, 'type' | 'currency' | 'pendingCurrency'>,
): { currency: string | null; previousCurrency: string | null } {
  return {
    currency: toWireCurrency(row.type, row.pendingCurrency ?? row.currency),
    previousCurrency: toWireCurrency(row.type, row.currency),
  };
}

export function toLimitDto(row: typeof userLimit.$inferSelect) {
  return {
    ...serializeRow(row, { dateFields: ['createdAt'] }),
    currency: toWireCurrency(row.type as LimitType, row.currency),
  };
}
