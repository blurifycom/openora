import { eq, sql, and } from 'drizzle-orm';
import type { WagerReversalArgs } from '@openora/core/contracts';
import {
  moneyIsPositive,
  type DrizzleTx,
  moneyCompare,
  moneyMultiplyDivide,
  moneySubtract,
  MONEY_ZERO,
  foldAsync,
} from '@openora/core/server';
import { promoRankRoundWager, promoRankPeriodWager } from '../../schema/index.js';
import { RANK_PERIOD_KINDS } from './rank-period-kinds.js';
import { openPeriodKey } from './open-period-key.js';
import { findNetLossPeriods } from './find-net-loss-periods.js';
import { lockRankRounds } from './lock-rank-rounds.js';
import { readPayoutAnchors } from './read-payout-anchors.js';
import { shiftNetLoss } from './shift-net-loss.js';

export async function reverseRankWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
  if (!moneyIsPositive(args.realAmount)) {
    return;
  }
  const anchors = await readPayoutAnchors(tx);
  if (!anchors) {
    return;
  }
  const rounds = await lockRankRounds(tx, args);
  const now = new Date();
  await foldAsync(rounds, {
    seed: args.realAmount,
    until: (remaining) => !moneyIsPositive(remaining),
    step: async (remaining, round) => {
      if (!moneyIsPositive(round.stake)) {
        return remaining;
      }
      const stake = moneyCompare(remaining, round.stake) >= 0 ? round.stake : remaining;
      const margin = moneyMultiplyDivide(round.margin, stake, round.stake);
      const ladderStake = moneyMultiplyDivide(round.ladderStake, stake, round.stake);
      const left = moneySubtract(remaining, stake);
      if (moneyCompare(stake, round.stake) === 0 && !moneyIsPositive(round.ladderWin)) {
        await tx.delete(promoRankRoundWager).where(eq(promoRankRoundWager.id, round.id));
      } else {
        await tx
          .update(promoRankRoundWager)
          .set({
            stake: sql`${promoRankRoundWager.stake} - ${stake}::numeric`,
            margin: sql`${promoRankRoundWager.margin} - ${margin}::numeric`,
            ladderStake: sql`${promoRankRoundWager.ladderStake} - ${ladderStake}::numeric`,
          })
          .where(eq(promoRankRoundWager.id, round.id));
      }
      if (round.netLossCounted && moneyIsPositive(ladderStake)) {
        await shiftNetLoss(tx, {
          userId: args.userId,
          currency: round.ladderCurrency,
          delta: moneySubtract(MONEY_ZERO, ladderStake),
          periods: await findNetLossPeriods(tx, round.createdAt, anchors, now),
        });
      }
      if (!moneyIsPositive(margin)) {
        return left;
      }
      for (const kind of RANK_PERIOD_KINDS) {
        await tx
          .update(promoRankPeriodWager)
          .set({
            margin: sql`GREATEST(0, ${promoRankPeriodWager.margin} - ${margin}::numeric)`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(promoRankPeriodWager.userId, args.userId),
              eq(promoRankPeriodWager.kind, kind),
              eq(promoRankPeriodWager.periodKey, openPeriodKey(kind, now, anchors)),
              eq(promoRankPeriodWager.currency, round.ladderCurrency),
            ),
          );
      }
      return left;
    },
  });
}
