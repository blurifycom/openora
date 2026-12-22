import { gte, lte } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { DateRange } from '@openora/core/contracts';

export function within(column: PgColumn, { dateFrom, dateTo }: DateRange) {
  return [
    ...(dateFrom ? [gte(column, new Date(dateFrom))] : []),
    ...(dateTo ? [lte(column, new Date(dateTo))] : []),
  ];
}
