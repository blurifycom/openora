import { and, eq, gt, desc, sql } from 'drizzle-orm';
import { type WagerReversalArgs, isoDay } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare, moneySubtract } from '@openora/core/server';
import { promoStreakRoundWager, promoStreakDailyWager } from '../../schema/index.js';
import { roundReversal } from '../shared/round-reversal.js';
import { undoTodayIfBelowMinimum } from './undo-today-if-below-minimum.js';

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

  let remaining = args.realAmount;
  for (const round of rounds) {
    if (moneyCompare(remaining, '0') <= 0) {
      return;
    }
    const reversed = roundReversal(round, remaining);
    remaining = moneySubtract(remaining, reversed.stake);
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
  }
}
