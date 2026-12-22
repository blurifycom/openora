import { eq, gte, lte } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { FinancialSummaryQuery } from '@openora/core/contracts';

export function inRange(
  at: PgColumn,
  currencyColumn: PgColumn,
  { dateFrom, dateTo, currency }: FinancialSummaryQuery,
) {
  return [
    ...(dateFrom ? [gte(at, new Date(dateFrom))] : []),
    ...(dateTo ? [lte(at, new Date(dateTo))] : []),
    ...(currency ? [eq(currencyColumn, currency)] : []),
  ];
}
