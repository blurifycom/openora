import { inArray, sql } from 'drizzle-orm';
import {
  isoDay,
  DAY_MS,
  type FinancialGgrQuery,
  type GgrSeries,
  type Granularity,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { walletTransaction } from '../../schema/index.js';
import { COMPLETED_STATUS, GGR_TOTAL, GGR_TYPES } from './ggr-total.js';

const DEFAULT_GGR_RANGE_DAYS = 30;

const GRANULARITY_INTERVALS: Record<Granularity, string> = {
  day: '1 day',
  week: '1 week',
  month: '1 month',
};

export function toBucketKey(bucket: Date | string): string {
  return isoDay(new Date(bucket));
}

export function resolveGgrRange(dateFrom?: string, dateTo?: string): { from: Date; to: Date } {
  const to = dateTo ? new Date(dateTo) : new Date();
  const from = dateFrom
    ? new Date(dateFrom)
    : new Date(to.getTime() - DEFAULT_GGR_RANGE_DAYS * DAY_MS);
  return { from, to };
}

export async function ggrSeries(
  drizzle: DrizzleService,
  { dateFrom, dateTo, currency, granularity }: FinancialGgrQuery,
): Promise<GgrSeries[]> {
  const range = resolveGgrRange(dateFrom, dateTo);
  const interval = GRANULARITY_INTERVALS[granularity];
  const currencyFilter = currency ? sql`and currency = ${currency}` : sql``;
  const forceCurrency = currency ? sql`union select ${currency}::text` : sql``;

  const result = await drizzle.db.execute<{
    currency: string;
    bucket: Date | string;
    ggr: string;
  }>(sql`
      with range as (
        select generate_series(
          date_trunc(${granularity}, ${range.from}::timestamptz),
          date_trunc(${granularity}, ${range.to}::timestamptz),
          ${interval}::interval
        ) as bucket
      ),
      currencies as (
        select distinct currency
        from ${walletTransaction}
        where status = ${COMPLETED_STATUS}
          and ${inArray(walletTransaction.type, GGR_TYPES)}
          and created_at between ${range.from} and ${range.to}
          ${currencyFilter}
        ${forceCurrency}
      ),
      buckets as (
        select c.currency, r.bucket from currencies c cross join range r
      ),
      agg as (
        select
          currency,
          date_trunc(${granularity}, created_at) as bucket,
          ${GGR_TOTAL} as ggr
        from ${walletTransaction}
        where status = ${COMPLETED_STATUS}
          and ${inArray(walletTransaction.type, GGR_TYPES)}
          and created_at between ${range.from} and ${range.to}
          ${currencyFilter}
        group by 1, 2
      )
      select b.currency, b.bucket, coalesce(agg.ggr, 0) as ggr
      from buckets b
      left join agg on agg.currency = b.currency and agg.bucket = b.bucket
      order by b.currency, b.bucket
    `);

  return seriesByCurrency(result.rows);
}

function seriesByCurrency(
  rows: readonly { currency: string; bucket: Date | string; ggr: string }[],
): GgrSeries[] {
  const series = rows.reduce((byCurrency, row) => {
    const points = byCurrency.get(row.currency)?.points ?? [];
    return byCurrency.set(row.currency, {
      currency: row.currency,
      points: [...points, { bucket: toBucketKey(row.bucket), ggr: row.ggr }],
    });
  }, new Map<string, GgrSeries>());
  return Array.from(series.values());
}
