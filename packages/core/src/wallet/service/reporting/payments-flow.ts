import { and, asc, count, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import {
  DAY_MS,
  PAYMENTS_FLOW_MAX_ROWS,
  type PaymentFlowRow,
  type PaymentFlowType,
  type PaymentFlowGranularity,
  type PaymentsFlowQuery,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { walletTransaction } from '../../schema/index.js';

const utcCreatedAt = sql`(${walletTransaction.createdAt} at time zone 'UTC')`;
const FLOW_BUCKETS: Record<PaymentFlowGranularity, SQL<string>> = {
  day: sql<string>`to_char(${utcCreatedAt}, 'YYYY-MM-DD')`,
  week: sql<string>`to_char(date_trunc('week', ${utcCreatedAt}), 'YYYY-MM-DD')`,
};
export const dayAfter = (isoDay: string) => new Date(Date.parse(isoDay) + DAY_MS);

export async function paymentsFlow(
  drizzle: DrizzleService,
  { dateFrom, dateTo, granularity, types, statuses, currency }: PaymentsFlowQuery,
): Promise<PaymentFlowRow[]> {
  const bucket = FLOW_BUCKETS[granularity];
  const type = sql<PaymentFlowType>`${walletTransaction.type}`;
  return drizzle.db
    .select({
      bucket,
      type,
      status: walletTransaction.status,
      currency: walletTransaction.currency,
      count: count(),
      amount: sql<string>`sum(${walletTransaction.amount})`,
    })
    .from(walletTransaction)
    .where(
      and(
        inArray(walletTransaction.type, [...types]),
        statuses ? inArray(walletTransaction.status, [...statuses]) : undefined,
        currency ? eq(walletTransaction.currency, currency) : undefined,
        gte(walletTransaction.createdAt, new Date(dateFrom)),
        lt(walletTransaction.createdAt, dayAfter(dateTo)),
      ),
    )
    .groupBy(bucket, walletTransaction.type, walletTransaction.status, walletTransaction.currency)
    .orderBy(
      asc(bucket),
      asc(walletTransaction.type),
      asc(walletTransaction.status),
      asc(walletTransaction.currency),
    )
    .limit(PAYMENTS_FLOW_MAX_ROWS + 1);
}
