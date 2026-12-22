import { eq } from 'drizzle-orm';
import type { WagerCloseArgs } from '@openora/core/contracts';
import { moneyIsPositive, type DrizzleTx, moneySubtract } from '@openora/core/server';
import { promoRankRoundWager } from '../../schema/index.js';
import type { RankDeps } from './rank.types.js';
import { findNetLossPeriods } from './find-net-loss-periods.js';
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
    if (
      round.netLossCounted ||
      (!moneyIsPositive(round.ladderStake) && !moneyIsPositive(round.ladderWin))
    ) {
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
