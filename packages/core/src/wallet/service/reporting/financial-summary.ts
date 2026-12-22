import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FinancialSummary, FinancialSummaryQuery } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { walletTransaction } from '../../schema/index.js';
import { COMPLETED_STATUS, GGR_TOTAL, SUMMARY_TYPES, sumOfType } from './ggr-total.js';
import { inRange } from './in-range.js';
import { sportsbookPromotionCost } from './sportsbook-promotion-cost.js';

export async function financialSummary(
  drizzle: DrizzleService,
  hasSportsbookLedger: () => Promise<boolean>,
  { dateFrom, dateTo, currency }: FinancialSummaryQuery,
): Promise<FinancialSummary> {
  const db = drizzle.db;
  const baseConditions = inRange(walletTransaction.createdAt, walletTransaction.currency, {
    dateFrom,
    dateTo,
    currency,
  });

  const totalsByRail = (type: 'deposit' | 'withdrawal') =>
    db
      .select({
        currency: walletTransaction.currency,
        rail: walletTransaction.rail,
        total: sql<string>`sum(${walletTransaction.amount})`,
      })
      .from(walletTransaction)
      .where(
        and(
          eq(walletTransaction.status, COMPLETED_STATUS),
          eq(walletTransaction.type, type),
          ...baseConditions,
        ),
      )
      .groupBy(walletTransaction.currency, walletTransaction.rail);

  const [deposits, withdrawals, promotionCost, byCurrency] = await Promise.all([
    totalsByRail('deposit'),
    totalsByRail('withdrawal'),
    hasSportsbookLedger().then((found) =>
      found ? sportsbookPromotionCost(drizzle, { dateFrom, dateTo, currency }) : [],
    ),
    db
      .select({
        currency: walletTransaction.currency,
        netDeposits: sql<string>`
            ${sumOfType('deposit')} - ${sumOfType('withdrawal')} - ${sumOfType('bonus')}
          `,
        ggr: sql<string>`${GGR_TOTAL}`,
        bonusCost: sql<string>`${sumOfType('bonus')}`,
        ngr: sql<string>`${GGR_TOTAL} - ${sumOfType('bonus')}`,
        fees: sql<string>`${sumOfType('fee')} - ${sumOfType('fee_refund')}`,
      })
      .from(walletTransaction)
      .where(
        and(
          eq(walletTransaction.status, COMPLETED_STATUS),
          inArray(walletTransaction.type, SUMMARY_TYPES),
          ...baseConditions,
        ),
      )
      .groupBy(walletTransaction.currency),
  ]);

  return {
    deposits,
    withdrawals,
    netDeposits: byCurrency.map((r) => ({ currency: r.currency, total: r.netDeposits })),
    ggr: byCurrency.map((r) => ({ currency: r.currency, total: r.ggr })),
    bonusCost: byCurrency.map((r) => ({ currency: r.currency, total: r.bonusCost })),
    sportsbookPromotionCost: promotionCost,
    ngr: byCurrency.map((r) => ({ currency: r.currency, total: r.ngr })),
    fees: byCurrency.map((r) => ({ currency: r.currency, total: r.fees })),
  };
}
