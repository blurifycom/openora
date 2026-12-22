import { and, eq, gt, desc, sql } from 'drizzle-orm';
import { type WagerReversalArgs, isoDay, type Uuid } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare, moneySubtract, foldAsync } from '@openora/core/server';
import {
  promoStreakRoundWager,
  promoStreakDailyWager,
  promoStreakConfig,
  promoPlayerStreak,
  promoStreakMilestoneGrant,
} from '../../schema/index.js';
import { roundReversal } from '../shared/round-reversal.js';
import { yesterdayOf } from '../shared/yesterday-of.js';

async function undoTodayIfBelowMinimum(tx: DrizzleTx, userId: Uuid, todayWagered: string) {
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

export async function reverseStreakWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
  const rounds = await tx
    .select({
      id: promoStreakRoundWager.id,
      day: promoStreakRoundWager.day,
      stake: promoStreakRoundWager.stake,
      wagered: promoStreakRoundWager.wagered,
    })
    .from(promoStreakRoundWager)
    .where(
      and(
        eq(promoStreakRoundWager.userId, args.userId),
        eq(promoStreakRoundWager.providerName, args.round.providerName),
        eq(promoStreakRoundWager.currency, args.currency),
        eq(promoStreakRoundWager.externalRoundId, args.round.externalRoundId),
        gt(promoStreakRoundWager.stake, '0'),
      ),
    )
    .orderBy(desc(promoStreakRoundWager.day))
    .for('update');

  await foldAsync(rounds, {
    seed: args.realAmount,
    until: (remaining) => moneyCompare(remaining, '0') <= 0,
    step: async (remaining, round) => {
      const reversed = roundReversal(round, remaining);
      await tx
        .update(promoStreakRoundWager)
        .set({
          stake: sql`${promoStreakRoundWager.stake} - ${reversed.stake}::numeric`,
          wagered: sql`${promoStreakRoundWager.wagered} - ${reversed.wagered}::numeric`,
        })
        .where(eq(promoStreakRoundWager.id, round.id));
      const [day] = await tx
        .update(promoStreakDailyWager)
        .set({
          wagered: sql`GREATEST(0, ${promoStreakDailyWager.wagered} - ${reversed.wagered}::numeric)`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(promoStreakDailyWager.userId, args.userId),
            eq(promoStreakDailyWager.day, round.day),
          ),
        )
        .returning({ wagered: promoStreakDailyWager.wagered });
      if (day && round.day === isoDay(new Date())) {
        await undoTodayIfBelowMinimum(tx, args.userId, day.wagered);
      }
      return moneySubtract(remaining, reversed.stake);
    },
  });
}
