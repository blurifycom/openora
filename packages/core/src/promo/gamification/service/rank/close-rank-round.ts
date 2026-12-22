import { eq } from 'drizzle-orm';
import type { WagerCloseArgs } from '@openora/core/contracts';
import { type DrizzleTx, moneySubtract } from '@openora/core/server';
import { promoRankRoundWager } from '../../schema/index.js';
import type { RankDeps } from '../shared/deps.js';
import { findNetLossPeriods } from './find-net-loss-periods.js';
import { isPositive } from './is-positive.js';
import { lockRankRounds } from './lock-rank-rounds.js';
import { readPayoutAnchors } from './read-payout-anchors.js';
import { shiftNetLoss } from './shift-net-loss.js';

export async function closeRankRound(
  deps: RankDeps,
  tx: DrizzleTx,
  args: WagerCloseArgs,
): Promise<void> {
  if (deps.periodicBasis !== 'margin') {
    return;
  }
  const anchors = await readPayoutAnchors(tx);
  if (!anchors) {
    return;
  }
  const now = new Date();
  for (const round of await lockRankRounds(tx, args)) {
    if (round.netLossCounted || (!isPositive(round.ladderStake) && !isPositive(round.ladderWin))) {
      continue;
    }
    await tx
      .update(promoRankRoundWager)
      .set({ netLossCounted: true })
      .where(eq(promoRankRoundWager.id, round.id));
    await shiftNetLoss(tx, {
      userId: args.userId,
      currency: round.ladderCurrency,
      delta: moneySubtract(round.ladderStake, round.ladderWin),
      periods: await findNetLossPeriods(tx, round.createdAt, anchors, now),
    });
  }
}
