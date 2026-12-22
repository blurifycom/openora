import type { DrizzleDb } from '@openora/core/server';
import { eq, and } from 'drizzle-orm';
import { type Uuid, isoDay } from '@openora/core/contracts';
import { type PlayerStreak, STREAK_CURRENCY } from '../../contract/index.js';
import {
  promoStreakConfig,
  promoPlayerRank,
  promoPlayerStreak,
  promoStreakDailyWager,
  promoStreakMilestoneGrant,
} from '../../schema/index.js';
import { isStreakLive } from '../shared/is-streak-live.js';
import { activeRakebackRate } from '../shared/active-rakeback-rate.js';
import { nextMilestoneAfter } from './next-milestone-after.js';
import { fixedRewardViews } from './fixed-reward-views.js';
import type { StreakServiceDeps } from './streak.types.js';

function unconfiguredStreak(isRanked: boolean): PlayerStreak {
  return {
    enabled: false,
    current: 0,
    best: 0,
    todayWagered: '0',
    dailyMinWager: '0',
    currency: STREAK_CURRENCY,
    isRanked,
    activeRate: null,
    nextMilestone: null,
    rakebackMilestones: [],
    fixedRewards: [],
  };
}

async function readStreakProgress(db: DrizzleDb, userId: Uuid, now: Date) {
  const [streak] = await db
    .select({
      current: promoPlayerStreak.current,
      best: promoPlayerStreak.best,
      lastQualifyingDay: promoPlayerStreak.lastQualifyingDay,
    })
    .from(promoPlayerStreak)
    .where(eq(promoPlayerStreak.userId, userId));
  const [wagered] = await db
    .select({ wagered: promoStreakDailyWager.wagered })
    .from(promoStreakDailyWager)
    .where(
      and(eq(promoStreakDailyWager.userId, userId), eq(promoStreakDailyWager.day, isoDay(now))),
    );
  const grants = await db
    .select({
      id: promoStreakMilestoneGrant.id,
      day: promoStreakMilestoneGrant.day,
      amount: promoStreakMilestoneGrant.amount,
      rolloverMultiplier: promoStreakMilestoneGrant.rolloverMultiplier,
      claimExpiryDays: promoStreakMilestoneGrant.claimExpiryDays,
      maxBet: promoStreakMilestoneGrant.maxBet,
      reachedAt: promoStreakMilestoneGrant.reachedAt,
      settledAt: promoStreakMilestoneGrant.settledAt,
      outcome: promoStreakMilestoneGrant.outcome,
      expiresAt: promoStreakMilestoneGrant.expiresAt,
    })
    .from(promoStreakMilestoneGrant)
    .where(eq(promoStreakMilestoneGrant.userId, userId));
  return { streak, wagered, grants };
}

export async function getPlayerStreak(
  deps: StreakServiceDeps,
  userId: Uuid,
): Promise<PlayerStreak> {
  const db = deps.drizzle.db;
  const now = new Date();
  const [config] = await db
    .select({
      enabled: promoStreakConfig.enabled,
      dailyMinWager: promoStreakConfig.dailyMinWager,
      rakebackMilestones: promoStreakConfig.rakebackMilestones,
      fixedRewards: promoStreakConfig.fixedRewards,
    })
    .from(promoStreakConfig);
  const [rank] = await db
    .select({ tierId: promoPlayerRank.tierId })
    .from(promoPlayerRank)
    .where(eq(promoPlayerRank.userId, userId));
  const isRanked = (rank?.tierId ?? null) !== null;
  if (!config) {
    return unconfiguredStreak(isRanked);
  }
  const { streak, wagered, grants } = await readStreakProgress(db, userId, now);
  const counting = config.enabled && isStreakLive(streak?.lastQualifyingDay ?? null, now);
  const current = counting ? (streak?.current ?? 0) : 0;
  const rate = counting ? activeRakebackRate(config.rakebackMilestones, current) : null;
  return {
    enabled: config.enabled,
    current,
    best: streak?.best ?? 0,
    todayWagered: wagered?.wagered ?? '0',
    dailyMinWager: config.dailyMinWager,
    currency: STREAK_CURRENCY,
    isRanked,
    activeRate: rate
      ? isRanked
        ? { mode: 'ranked', percent: rate.rankedUpliftPercent }
        : { mode: 'unranked', percent: rate.unrankedRatePercent }
      : null,
    nextMilestone: config.enabled
      ? nextMilestoneAfter({
          current,
          rakebackMilestones: config.rakebackMilestones,
          fixedRewards: config.fixedRewards,
          grants,
        })
      : null,
    rakebackMilestones: config.rakebackMilestones,
    fixedRewards: fixedRewardViews(config.fixedRewards, grants, now),
  };
}
