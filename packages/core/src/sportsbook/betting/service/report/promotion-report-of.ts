import { eq, sql, and, gt, isNotNull, asc } from 'drizzle-orm';
import type { DateRange } from '@openora/core/contracts';
import { type DrizzleService, sumMoney } from '@openora/core/server';
import type { SportsbookPromotionReportRow } from '../../contract/index.js';
import { sportsbookBetTransaction, sportsbookBet } from '../../schema/index.js';
import { within } from '../shared/within.js';

export function promotionReportOf(
  db: DrizzleService['db'],
  range: DateRange,
): Promise<SportsbookPromotionReportRow[]> {
  const tx = sportsbookBetTransaction;
  const partOf = (kind: 'settle' | 'reopen') => sumMoney(tx.promotionAmount, eq(tx.kind, kind));
  return db
    .select({
      type: sql<SportsbookPromotionReportRow['type']>`${sportsbookBet.promotionType}`,
      funder: sql<SportsbookPromotionReportRow['funder']>`${sportsbookBet.promotionFunder}`,
      currency: sportsbookBet.currency,
      bets: sql<number>`count(*) filter (where ${tx.kind} = 'settle')`.mapWith(Number),
      promotionPaid: partOf('settle'),
      promotionReversed: partOf('reopen'),
    })
    .from(tx)
    .innerJoin(sportsbookBet, eq(sportsbookBet.id, tx.betId))
    .where(
      and(
        gt(tx.promotionAmount, '0'),
        isNotNull(sportsbookBet.promotionType),
        ...within(tx.createdAt, range),
      ),
    )
    .groupBy(sportsbookBet.promotionType, sportsbookBet.promotionFunder, sportsbookBet.currency)
    .orderBy(
      asc(sportsbookBet.promotionType),
      asc(sportsbookBet.promotionFunder),
      asc(sportsbookBet.currency),
    );
}
