import { gt, isNotNull, or, sql, eq, and, asc, gte } from 'drizzle-orm';
import { promoPlayerRank, promoRankTier, promoRankPeriodWager } from '../../schema/index.js';
import type { RankPeriodKind } from './rank-period-kinds.js';
import type { RankPeriod } from './last-complete-period.js';
import type { RankPayoutDeps } from './rank.types.js';
import { BATCH } from '../shared/batch.js';
import { PERIOD_BONUS } from './period-bonus.js';

export function findPlayersOwed(
  deps: RankPayoutDeps,
  {
    kind,
    period,
    bonus,
  }: { kind: RankPeriodKind; period: RankPeriod; bonus: (typeof PERIOD_BONUS)[RankPeriodKind] },
  after: string,
  activity: { requiresActivity: boolean; minimumWager: string | null },
) {
  const columns = {
    userId: promoPlayerRank.userId,
    tierId: promoRankTier.id,
    amount: bonus.amount,
    percent: bonus.percent,
    netLossPercent: bonus.netLossPercent,
    currency: promoRankTier.currency,
  };
  const holdsAnAmount = [
    gt(promoPlayerRank.userId, after),
    deps.periodicBasis === 'flat'
      ? isNotNull(bonus.amount)
      : or(isNotNull(bonus.percent), isNotNull(bonus.netLossPercent)),
  ];

  if (deps.periodicBasis === 'flat' && !activity.requiresActivity) {
    return deps.drizzle.db
      .select({
        ...columns,
        margin: sql<string | null>`null`,
        netLoss: sql<string | null>`null`,
      })
      .from(promoPlayerRank)
      .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
      .where(and(...holdsAnAmount))
      .orderBy(asc(promoPlayerRank.userId))
      .limit(BATCH);
  }

  return deps.drizzle.db
    .select({
      ...columns,
      margin: promoRankPeriodWager.margin,
      netLoss: promoRankPeriodWager.netLoss,
    })
    .from(promoPlayerRank)
    .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
    .innerJoin(
      promoRankPeriodWager,
      and(
        eq(promoRankPeriodWager.userId, promoPlayerRank.userId),
        eq(promoRankPeriodWager.kind, kind),
        eq(promoRankPeriodWager.periodKey, period.sourceRef),
      ),
    )
    .where(
      and(
        ...holdsAnAmount,
        ...(activity.requiresActivity ? [eq(promoRankPeriodWager.staked, true)] : []),
        ...(activity.minimumWager === null
          ? []
          : [gte(promoRankPeriodWager.wagered, activity.minimumWager)]),
      ),
    )
    .orderBy(asc(promoPlayerRank.userId))
    .limit(BATCH);
}
