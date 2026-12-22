import { sql, eq } from 'drizzle-orm';
import {
  type WagerTrackingArgs,
  type WagerTrackingWalletCredit,
  isoDay,
  DAY_MS,
} from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare } from '@openora/core/server';
import { STREAK_CURRENCY } from '../../contract/index.js';
import {
  promoStreakConfig,
  promoStreakDailyWager,
  promoStreakRoundWager,
  promoPlayerStreak,
  promoStreakMilestoneGrant,
} from '../../schema/index.js';
import { countsToward } from '../shared/counts-toward.js';
import { yesterdayOf } from '../shared/yesterday-of.js';
import type { StreakServiceDeps } from '../shared/deps.js';

export async function recordStreakWager(
  deps: StreakServiceDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (moneyCompare(args.realAmount, '0') <= 0) {
    return [];
  }
  const [config] = await tx
    .select({
      enabled: promoStreakConfig.enabled,
      dailyMinWager: promoStreakConfig.dailyMinWager,
      eligibleProducts: promoStreakConfig.eligibleProducts,
      fixedRewards: promoStreakConfig.fixedRewards,
    })
    .from(promoStreakConfig);
  if (
    !config?.enabled ||
    moneyCompare(config.dailyMinWager, '0') <= 0 ||
    !countsToward(config.eligibleProducts, args.context.product)
  ) {
    return [];
  }
  const amount =
    args.currency === STREAK_CURRENCY
      ? args.realAmount
      : await deps.rates.convert(args.realAmount, args.currency, STREAK_CURRENCY, tx);
  if (amount === null) {
    deps.logger.warn(
      { userId: args.userId, from: args.currency, to: STREAK_CURRENCY, amount: args.realAmount },
      'streak wager skipped - no exchange rate',
    );
    return [];
  }

  const now = new Date();
  const today = isoDay(now);
  const yesterday = yesterdayOf(now);
  const [day] = await tx
    .insert(promoStreakDailyWager)
    .values({ userId: args.userId, day: today, currency: STREAK_CURRENCY, wagered: amount })
    .onConflictDoUpdate({
      target: [promoStreakDailyWager.userId, promoStreakDailyWager.day],
      set: {
        wagered: sql`CASE WHEN ${promoStreakDailyWager.currency} = ${STREAK_CURRENCY} THEN ${promoStreakDailyWager.wagered} + ${amount}::numeric ELSE ${amount}::numeric END`,
        currency: STREAK_CURRENCY,
        updatedAt: sql`now()`,
      },
    })
    .returning({ wagered: promoStreakDailyWager.wagered });
  if (args.round) {
    await tx
      .insert(promoStreakRoundWager)
      .values({
        userId: args.userId,
        providerName: args.round.providerName,
        currency: args.currency,
        externalRoundId: args.round.externalRoundId,
        day: today,
        stake: args.realAmount,
        wagered: amount,
      })
      .onConflictDoUpdate({
        target: [
          promoStreakRoundWager.userId,
          promoStreakRoundWager.providerName,
          promoStreakRoundWager.currency,
          promoStreakRoundWager.externalRoundId,
          promoStreakRoundWager.day,
        ],
        set: {
          stake: sql`${promoStreakRoundWager.stake} + ${args.realAmount}::numeric`,
          wagered: sql`${promoStreakRoundWager.wagered} + ${amount}::numeric`,
        },
      });
  }
  if (!day || moneyCompare(day.wagered, config.dailyMinWager) < 0) {
    return [];
  }

  const next = sql`(CASE WHEN ${promoPlayerStreak.lastQualifyingDay} = ${yesterday}::date THEN ${promoPlayerStreak.current} + 1 ELSE 1 END)`;
  const [advanced] = await tx
    .insert(promoPlayerStreak)
    .values({ userId: args.userId, current: 1, best: 1, lastQualifyingDay: today })
    .onConflictDoUpdate({
      target: promoPlayerStreak.userId,
      set: {
        current: next,
        best: sql`GREATEST(${promoPlayerStreak.best}, ${next})`,
        lastQualifyingDay: today,
        updatedAt: sql`now()`,
      },
      setWhere: sql`${promoPlayerStreak.lastQualifyingDay} is distinct from ${today}::date`,
    })
    .returning({ current: promoPlayerStreak.current });
  if (!advanced) {
    return [];
  }

  const reward = config.fixedRewards.find((candidate) => candidate.day === advanced.current);
  if (reward) {
    const captured = {
      reachedAt: now,
      settledAt: null,
      outcome: null,
      announcedAt: null,
      amount: reward.amount,
      rolloverMultiplier: reward.rolloverMultiplier,
      claimExpiryDays: reward.claimExpiryDays,
      maxBet: reward.maxBet ?? null,
      expiresAt: new Date(now.getTime() + reward.claimExpiryDays * DAY_MS),
    };
    await tx
      .insert(promoStreakMilestoneGrant)
      .values({ userId: args.userId, day: advanced.current, ...captured })
      .onConflictDoUpdate({
        target: [promoStreakMilestoneGrant.userId, promoStreakMilestoneGrant.day],
        set: captured,
        setWhere: eq(promoStreakMilestoneGrant.outcome, 'reversed'),
      });
  }
  return [];
}
