import { sql, eq } from 'drizzle-orm';
import type { WagerWinArgs } from '@openora/core/contracts';
import {
  type DrizzleTx,
  moneyAdd,
  MONEY_ZERO,
  moneyMultiplyDivide,
  moneySubtract,
} from '@openora/core/server';
import { promoRankRoundWager } from '../../schema/index.js';
import type { RankDeps } from '../shared/deps.js';
import { findNetLossPeriods } from './find-net-loss-periods.js';
import { isPositive } from './is-positive.js';
import { lockRankRounds } from './lock-rank-rounds.js';
import { readPayoutAnchors } from './read-payout-anchors.js';
import { shiftNetLoss } from './shift-net-loss.js';

export async function recordRankWin(
  deps: RankDeps,
  tx: DrizzleTx,
  args: WagerWinArgs,
): Promise<void> {
  if (deps.periodicBasis !== 'margin' || !isPositive(args.realAmount)) {
    return;
  }
  const anchors = await readPayoutAnchors(tx);
  if (!anchors) {
    return;
  }
  const rounds = await lockRankRounds(tx, args);
  const staked = rounds.reduce((sum, round) => moneyAdd(sum, round.stake), MONEY_ZERO);
  if (!isPositive(staked)) {
    return;
  }
  const now = new Date();
  for (const round of rounds) {
    const win = moneyMultiplyDivide(round.ladderStake, args.realAmount, staked);
    if (!isPositive(win)) {
      continue;
    }
    await tx
      .update(promoRankRoundWager)
      .set({ ladderWin: sql`${promoRankRoundWager.ladderWin} + ${win}::numeric` })
      .where(eq(promoRankRoundWager.id, round.id));
    if (round.netLossCounted) {
      await shiftNetLoss(tx, {
        userId: args.userId,
        currency: round.ladderCurrency,
        delta: moneySubtract(MONEY_ZERO, win),
        periods: await findNetLossPeriods(tx, round.createdAt, anchors, now),
      });
    }
  }
}
