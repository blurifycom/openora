import { dayRangeInstants } from '@openora/core/contracts';
import { type DrizzleService, moneySubtract, moneyAdd } from '@openora/core/server';
import {
  type PromotionReportInput,
  type PromotionReport,
  resolvePromotionReportRange,
  PROMOTION_REPORT_MAX_ROWS,
  PROMOTION_REPORT_MAX_CURRENCIES,
} from '../../contract/index.js';
import { promotionReportOf } from './promotion-report-of.js';

type Figures = {
  bets: number;
  promotionPaid: string;
  promotionReversed: string;
  net: string;
};

type PromotionRow = Awaited<ReturnType<typeof promotionReportOf>>[number];

const NONE: Figures = { bets: 0, promotionPaid: '0', promotionReversed: '0', net: '0' };

function figuresOf(row: PromotionRow): Figures {
  return {
    bets: row.bets,
    promotionPaid: row.promotionPaid,
    promotionReversed: row.promotionReversed,
    net: moneySubtract(row.promotionPaid, row.promotionReversed),
  };
}

function addFigures(a: Figures, b: Figures): Figures {
  return {
    bets: a.bets + b.bets,
    promotionPaid: moneyAdd(a.promotionPaid, b.promotionPaid),
    promotionReversed: moneyAdd(a.promotionReversed, b.promotionReversed),
    net: moneyAdd(a.net, b.net),
  };
}

function currencyReport(
  currency: string,
  rows: PromotionRow[],
): PromotionReport['currencies'][number] {
  return {
    currency,
    ...rows.map(figuresOf).reduce(addFigures, NONE),
    promotions: rows
      .slice(0, PROMOTION_REPORT_MAX_ROWS)
      .map((row) => ({ type: row.type, funder: row.funder, ...figuresOf(row) })),
  };
}

export async function promotionReport(
  drizzle: DrizzleService,
  { currency, ...dates }: PromotionReportInput,
  now = new Date(),
): Promise<PromotionReport> {
  const range = resolvePromotionReportRange(dates, now);
  const { from, to } = dayRangeInstants(range);
  const rows = await promotionReportOf(drizzle.db, {
    dateFrom: from.toISOString(),
    dateTo: to.toISOString(),
  });
  const wanted = currency?.toUpperCase();
  const reported = rows.filter((row) => wanted === undefined || row.currency === wanted);
  const currencies = [...new Set(reported.map((row) => row.currency))]
    .map((code) =>
      currencyReport(
        code,
        reported.filter((row) => row.currency === code),
      ),
    )
    .toSorted((a, b) => a.currency.localeCompare(b.currency));
  return {
    ...range,
    currencies: currencies.slice(0, PROMOTION_REPORT_MAX_CURRENCIES),
    truncated: currencies.length > PROMOTION_REPORT_MAX_CURRENCIES,
  };
}
