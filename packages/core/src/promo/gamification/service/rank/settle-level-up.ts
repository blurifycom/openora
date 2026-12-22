import { and, eq, isNull } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type RankRewardTerms, promoRankLevelUp } from '../../schema/index.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { grantRankReward } from './grant-rank-reward.js';
import { isPayoutBlocked } from './is-payout-blocked.js';
import type { PayoutSettings } from './rank.types.js';

export async function settleLevelUp(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  id: Uuid,
  terms: RankRewardTerms,
  payout: PayoutSettings,
) {
  const [row] = await tx
    .select({
      userId: promoRankLevelUp.userId,
      tierId: promoRankLevelUp.tierId,
      currency: promoRankLevelUp.currency,
      amount: promoRankLevelUp.amount,
    })
    .from(promoRankLevelUp)
    .where(and(eq(promoRankLevelUp.id, id), isNull(promoRankLevelUp.settledAt)))
    .for('update', { skipLocked: true });
  if (!row) {
    return null;
  }
  const settle = (outcome: string, grantId: string | null = null) =>
    tx
      .update(promoRankLevelUp)
      .set({ settledAt: new Date(), outcome, grantId })
      .where(eq(promoRankLevelUp.id, id));

  if (await isPayoutBlocked(deps, row.userId, tx)) {
    await settle('restricted');
    return null;
  }
  const paid = await grantRankReward(deps, tx, row, `rank-level-up:${row.tierId}`, terms, payout);
  await settle('granted', paid?.grantId ?? null);
  return paid;
}
