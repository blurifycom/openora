import { and, eq, asc } from 'drizzle-orm';
import type { WagerReversalArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRankRoundWager } from '../../schema/index.js';

export function lockRankRounds(
  tx: DrizzleTx,
  key: Pick<WagerReversalArgs, 'userId' | 'currency' | 'round'>,
) {
  return tx
    .select()
    .from(promoRankRoundWager)
    .where(
      and(
        eq(promoRankRoundWager.userId, key.userId),
        eq(promoRankRoundWager.providerName, key.round.providerName),
        eq(promoRankRoundWager.currency, key.currency),
        eq(promoRankRoundWager.externalRoundId, key.round.externalRoundId),
      ),
    )
    .orderBy(asc(promoRankRoundWager.ladderCurrency))
    .for('update');
}
