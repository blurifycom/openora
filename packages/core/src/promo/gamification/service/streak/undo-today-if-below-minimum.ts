import { and, eq, sql } from 'drizzle-orm';
import { type Uuid, isoDay } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare } from '@openora/core/server';
import {
  promoStreakConfig,
  promoPlayerStreak,
  promoStreakMilestoneGrant,
} from '../../schema/index.js';
import { yesterdayOf } from '../shared/yesterday-of.js';

export async function undoTodayIfBelowMinimum(tx: DrizzleTx, userId: Uuid, todayWagered: string) {
  const [config] = await tx
    .select({ dailyMinWager: promoStreakConfig.dailyMinWager })
    .from(promoStreakConfig);
  if (!config || moneyCompare(todayWagered, config.dailyMinWager) >= 0) {
    return;
  }
  const now = new Date();
  const today = isoDay(now);
  const [streak] = await tx
    .select({ current: promoPlayerStreak.current })
    .from(promoPlayerStreak)
    .where(
      and(eq(promoPlayerStreak.userId, userId), eq(promoPlayerStreak.lastQualifyingDay, today)),
    )
    .for('update');
  if (!streak || streak.current < 1) {
    return;
  }
  const reached = streak.current;
  const [milestone] = await tx
    .select({
      id: promoStreakMilestoneGrant.id,
      settledAt: promoStreakMilestoneGrant.settledAt,
      outcome: promoStreakMilestoneGrant.outcome,
      reachedAt: promoStreakMilestoneGrant.reachedAt,
    })
    .from(promoStreakMilestoneGrant)
    .where(
      and(eq(promoStreakMilestoneGrant.userId, userId), eq(promoStreakMilestoneGrant.day, reached)),
    )
    .for('update');
  const reachedToday = milestone !== undefined && isoDay(milestone.reachedAt) === today;
  if (reachedToday && milestone.outcome === 'granted') {
    return;
  }
  if (reachedToday && !milestone.settledAt) {
    await tx
      .update(promoStreakMilestoneGrant)
      .set({ settledAt: now, outcome: 'reversed' })
      .where(eq(promoStreakMilestoneGrant.id, milestone.id));
  }
  await tx
    .update(promoPlayerStreak)
    .set({
      current: reached - 1,
      lastQualifyingDay: reached > 1 ? yesterdayOf(now) : null,
      updatedAt: sql`now()`,
    })
    .where(eq(promoPlayerStreak.userId, userId));
}
