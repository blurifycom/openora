import { MINUTE_MS } from '@openora/core/contracts';
import type { CacheAdapter, MoneyReportingPort, PaymentsFlowQuery } from '@openora/core/contracts';
import { moneyAdd } from '@openora/core/server';
import {
  FINANCIAL_SUMMARY_MAX_CURRENCIES,
  FINANCIAL_SUMMARY_MAX_PRODUCT_ROWS,
  PAYMENTS_FLOW_MAX_ROWS,
  PAYMENT_FLOW_TYPES,
  resolveFinancialSummaryRange,
  resolveGgrSummaryRange,
  resolvePaymentsFlowRange,
  type FinancialCurrencyTotals,
  type FinancialSummaryInput,
  type FinancialSummaryOverview,
  type MoneyByCurrency,
  type MoneyByCurrencyRail,
  type PaymentsFlow,
  type PaymentsFlowInput,
  type ProductRevenue,
  type FinancialGgrQuery,
  type FinancialSummary,
  type FinancialSummaryQuery,
  type GgrSeries,
  type GgrSummaryInput,
} from '../contract/index.js';

const ANALYTICS_CACHE_TTL_MS = MINUTE_MS;

function sumByCurrency(rows: readonly MoneyByCurrencyRail[]): Map<string, string> {
  const sums = new Map<string, string>();
  for (const row of rows) {
    sums.set(row.currency, moneyAdd(sums.get(row.currency) ?? '0', row.total));
  }
  return sums;
}

function byCurrency(rows: readonly MoneyByCurrency[]): Map<string, string> {
  return new Map(rows.map((row) => [row.currency, row.total]));
}

function totalsPerCurrency(summary: FinancialSummary): FinancialCurrencyTotals[] {
  const deposits = sumByCurrency(summary.deposits);
  const withdrawals = sumByCurrency(summary.withdrawals);
  const netDeposits = byCurrency(summary.netDeposits);
  const ggr = byCurrency(summary.ggr);
  const bonusCost = byCurrency(summary.bonusCost);
  const ngr = byCurrency(summary.ngr);
  const currencies = new Set([...deposits.keys(), ...withdrawals.keys(), ...ggr.keys()]);
  return [...currencies].toSorted().map((currency) => ({
    currency,
    deposits: deposits.get(currency) ?? '0',
    withdrawals: withdrawals.get(currency) ?? '0',
    netDeposits: netDeposits.get(currency) ?? '0',
    ggr: ggr.get(currency) ?? '0',
    bonusCost: bonusCost.get(currency) ?? '0',
    ngr: ngr.get(currency) ?? '0',
  }));
}

type FinancialAnalyticsDeps = {
  reporting: MoneyReportingPort;
  cache: CacheAdapter;
};

async function summary(
  deps: FinancialAnalyticsDeps,
  query: FinancialSummaryQuery,
): Promise<FinancialSummary> {
  return cached(deps, 'financial.summary.v3', query, () => deps.reporting.summary(query));
}

async function ggr(deps: FinancialAnalyticsDeps, query: FinancialGgrQuery): Promise<GgrSeries[]> {
  return cached(deps, 'financial.ggr', query, () => deps.reporting.ggr(query));
}

async function products(
  deps: FinancialAnalyticsDeps,
  query: FinancialSummaryQuery,
): Promise<ProductRevenue[]> {
  return cached(deps, 'financial.products', query, () => deps.reporting.products(query));
}

async function ggrSummary(
  deps: FinancialAnalyticsDeps,
  { currency, granularity, ...dates }: GgrSummaryInput,
  now = new Date(),
) {
  const range = resolveGgrSummaryRange(dates, now);
  const series = await ggr(deps, {
    dateFrom: `${range.dateFrom}T00:00:00.000Z`,
    dateTo: `${range.dateTo}T23:59:59.999Z`,
    currency: currency?.toUpperCase(),
    granularity,
  });
  return { ...range, granularity, series };
}

async function financialSummary(
  deps: FinancialAnalyticsDeps,
  { currency, ...dates }: FinancialSummaryInput,
  now = new Date(),
): Promise<FinancialSummaryOverview> {
  const range = resolveFinancialSummaryRange(dates, now);
  const query = {
    dateFrom: `${range.dateFrom}T00:00:00.000Z`,
    dateTo: `${range.dateTo}T23:59:59.999Z`,
    currency: currency?.toUpperCase(),
  };
  const [totals, revenue] = await Promise.all([summary(deps, query), products(deps, query)]);
  const currencies = totalsPerCurrency(totals);
  return {
    ...range,
    currencies: currencies.slice(0, FINANCIAL_SUMMARY_MAX_CURRENCIES),
    products: revenue.slice(0, FINANCIAL_SUMMARY_MAX_PRODUCT_ROWS),
    truncated:
      currencies.length > FINANCIAL_SUMMARY_MAX_CURRENCIES ||
      revenue.length > FINANCIAL_SUMMARY_MAX_PRODUCT_ROWS,
  };
}

async function paymentsFlow(
  deps: FinancialAnalyticsDeps,
  { dateFrom, dateTo, types, statuses, currency, granularity }: PaymentsFlowInput,
  now = new Date(),
): Promise<PaymentsFlow> {
  const range = resolvePaymentsFlowRange({ dateFrom, dateTo }, now);
  const query: PaymentsFlowQuery = {
    ...range,
    granularity,
    types: types ?? PAYMENT_FLOW_TYPES,
    statuses: statuses ?? null,
    currency: currency?.toUpperCase() ?? null,
  };
  const rows = await cached(deps, 'payments.flow', query, () => deps.reporting.paymentsFlow(query));
  return {
    ...range,
    granularity,
    rows: rows.slice(0, PAYMENTS_FLOW_MAX_ROWS),
    truncated: rows.length > PAYMENTS_FLOW_MAX_ROWS,
  };
}

async function cached<T>(
  deps: FinancialAnalyticsDeps,
  scope: string,
  query: object,
  compute: () => Promise<T>,
): Promise<T> {
  const key = `analytics:${scope}:${JSON.stringify(query, Object.keys(query).toSorted())}`;
  const cached = await deps.cache.get<T>(key);
  if (cached !== undefined) {
    return cached;
  }
  const value = await compute();
  await deps.cache.set(key, value, { ttlMs: ANALYTICS_CACHE_TTL_MS });
  return value;
}

export function createFinancialAnalyticsService(deps: FinancialAnalyticsDeps) {
  return {
    summary: (query: FinancialSummaryQuery) => summary(deps, query),
    ggr: (query: FinancialGgrQuery) => ggr(deps, query),
    products: (query: FinancialSummaryQuery) => products(deps, query),
    ggrSummary: (input: GgrSummaryInput, now?: Date) => ggrSummary(deps, input, now),
    financialSummary: (input: FinancialSummaryInput, now?: Date) =>
      financialSummary(deps, input, now),
    paymentsFlow: (input: PaymentsFlowInput, now?: Date) => paymentsFlow(deps, input, now),
  };
}

export type FinancialAnalyticsService = ReturnType<typeof createFinancialAnalyticsService>;
