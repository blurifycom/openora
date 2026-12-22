import { and, eq, gt, isNotNull, sql } from 'drizzle-orm';
import type { FinancialSummaryQuery } from '@openora/core/contracts';
import { MONEY_ZERO, type DrizzleService } from '@openora/core/server';
import { sportsbookBet, sportsbookBetTransaction } from '@openora/core/sportsbook/schema/betting';
import { inRange } from './in-range.js';

export function sportsbookPromotionCost(drizzle: DrizzleService, query: FinancialSummaryQuery) {
  const tx = sportsbookBetTransaction;
  const bet = sportsbookBet;
  const partOf = (kind: 'settle' | 'reopen') =>
    sql`coalesce(sum(${tx.promotionAmount}) filter (where ${tx.kind} = ${kind}), 0)`;
  return drizzle.db
    .select({
      currency: bet.currency,
      total: sql<string>`${partOf('settle')} - ${partOf('reopen')}`,
    })
    .from(tx)
    .innerJoin(bet, eq(bet.id, tx.betId))
    .where(
      and(
        gt(tx.promotionAmount, MONEY_ZERO),
        isNotNull(bet.promotionType),
        ...inRange(tx.createdAt, bet.currency, query),
      ),
    )
    .groupBy(bet.currency)
    .orderBy(bet.currency);
}
