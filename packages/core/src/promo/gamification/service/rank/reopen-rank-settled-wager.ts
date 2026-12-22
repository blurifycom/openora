import { eq } from 'drizzle-orm';
import type { WagerReversalArgs } from '@openora/core/contracts';
import { type DrizzleTx, MONEY_ZERO, moneySubtract } from '@openora/core/server';
import { promoRankRoundWager } from '../../schema/index.js';
import type { RankDeps } from '../shared/deps.js';
import { findNetLossPeriods } from './find-net-loss-periods.js';
import { lockRankRounds } from './lock-rank-rounds.js';
import { readPayoutAnchors } from './read-payout-anchors.js';
import { shiftNetLoss } from './shift-net-loss.js';

export async function reopenRankSettledWager(
  deps: RankDeps,
  tx: DrizzleTx,
  args: WagerReversalArgs,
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
    if (!round.netLossCounted) {
      continue;
    }
    await tx
      .update(promoRankRoundWager)
      .set({ netLossCounted: false, ladderWin: MONEY_ZERO })
      .where(eq(promoRankRoundWager.id, round.id));
    await shiftNetLoss(tx, {
      userId: args.userId,
      currency: round.ladderCurrency,
      delta: moneySubtract(round.ladderWin, round.ladderStake),
      periods: await findNetLossPeriods(tx, round.createdAt, anchors, now),
    });
  }
}
