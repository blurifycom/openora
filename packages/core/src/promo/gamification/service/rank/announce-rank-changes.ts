import { eq, and, or, isNull, gt, sql, asc } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { moneyCompare, mapConcurrent, foldAsync, walkPages } from '@openora/core/server';
import { promoRankTier, promoPlayerRank, promoRankLevelUp } from '../../schema/index.js';
import type { RankPayoutDeps, RankChanged } from './rank.types.js';
import { BATCH } from '../shared/batch.js';
import { isPayoutBlocked } from './is-payout-blocked.js';

function readUnannouncedRanks(deps: RankPayoutDeps, after: string) {
  const announcedTier = alias(promoRankTier, 'announced_tier');
  return deps.drizzle.db
    .select({
      userId: promoPlayerRank.userId,
      previousTierId: promoPlayerRank.announcedTierId,
      tierId: promoRankTier.id,
      position: promoRankTier.position,
      wagerThreshold: promoRankTier.wagerThreshold,
      tierName: promoRankTier.name,
      currency: promoRankTier.currency,
      rakebackPercent: promoRankTier.rakebackPercent,
      levelUpBonus: promoRankLevelUp.amount,
      dailyBonus: promoRankTier.dailyBonus,
      weeklyBonus: promoRankTier.weeklyBonus,
      monthlyBonus: promoRankTier.monthlyBonus,
      dailyBonusPercent: promoRankTier.dailyBonusPercent,
      weeklyBonusPercent: promoRankTier.weeklyBonusPercent,
      monthlyBonusPercent: promoRankTier.monthlyBonusPercent,
      dailyNetLossPercent: promoRankTier.dailyNetLossPercent,
      weeklyNetLossPercent: promoRankTier.weeklyNetLossPercent,
      monthlyNetLossPercent: promoRankTier.monthlyNetLossPercent,
    })
    .from(promoPlayerRank)
    .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
    .leftJoin(announcedTier, eq(announcedTier.id, promoPlayerRank.announcedTierId))
    .leftJoin(
      promoRankLevelUp,
      and(
        eq(promoRankLevelUp.userId, promoPlayerRank.userId),
        eq(promoRankLevelUp.tierId, promoPlayerRank.tierId),
        or(isNull(promoRankLevelUp.outcome), eq(promoRankLevelUp.outcome, 'granted')),
        or(isNull(announcedTier.position), gt(promoRankTier.position, announcedTier.position)),
      ),
    )
    .where(
      and(
        gt(promoPlayerRank.userId, after),
        sql`${promoPlayerRank.announcedTierId} IS DISTINCT FROM ${promoPlayerRank.tierId}`,
      ),
    )
    .orderBy(asc(promoPlayerRank.userId))
    .limit(BATCH);
}

type UnannouncedRank = Awaited<ReturnType<typeof readUnannouncedRanks>>[number];

async function markRankAnnounced(
  deps: RankPayoutDeps,
  change: Omit<UnannouncedRank, 'wagerThreshold'>,
) {
  const [caughtUp] = await deps.drizzle.db
    .update(promoPlayerRank)
    .set({ announcedTierId: change.tierId })
    .where(
      and(
        eq(promoPlayerRank.userId, change.userId),
        eq(promoPlayerRank.tierId, change.tierId),
        change.previousTierId === null
          ? isNull(promoPlayerRank.announcedTierId)
          : eq(promoPlayerRank.announcedTierId, change.previousTierId),
      ),
    )
    .returning({ userId: promoPlayerRank.userId });
  return Boolean(caughtUp);
}

async function announcePage(deps: RankPayoutDeps, due: UnannouncedRank[]) {
  const announced = await mapConcurrent(due, 1, async ({ wagerThreshold, ...change }) => {
    try {
      const silent =
        moneyCompare(wagerThreshold, '0') === 0 || (await isPayoutBlocked(deps, change.userId));
      const caughtUp = await markRankAnnounced(deps, change);
      return caughtUp && !silent ? [{ ...change, periodicBasis: deps.periodicBasis }] : [];
    } catch (err) {
      deps.logger.error({ err, userId: change.userId }, 'rank change announcement failed');
      return [];
    }
  });
  return announced.flat();
}

const FIRST_USER_ID = '00000000-0000-0000-0000-000000000000';

export async function announceRankChanges(deps: RankPayoutDeps): Promise<RankChanged[]> {
  if (!deps.eligibility) {
    deps.logger.warn({}, 'rank change announcements skipped - play eligibility not bound');
    return [];
  }
  const pages = walkPages({
    read: (after: string | null) => readUnannouncedRanks(deps, after ?? FIRST_USER_ID),
    next: (due) => (due.length < BATCH ? null : due.at(-1)?.userId),
  });
  const announced = await foldAsync(pages, {
    seed: [] as RankChanged[][],
    step: async (batches, due) => [...batches, await announcePage(deps, due)],
  });
  return announced.flat();
}
