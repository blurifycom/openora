import { mapConcurrent } from '@openora/core/server';
import { isNull, asc, and, eq } from 'drizzle-orm';
import { promoRankLevelUp, type RankRewardTerms } from '../../schema/index.js';
import type { RankPayoutDeps, PayoutSettings } from './rank.types.js';
import { announceGranted } from './announce-granted.js';
import { BATCH } from '../shared/batch.js';
import { readRewardSettings } from './read-reward-settings.js';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { grantRankReward } from './grant-rank-reward.js';
import { isPayoutBlocked } from './is-payout-blocked.js';
import type { BonusGranted } from '../shared/shared.types.js';

async function settleLevelUp(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  id: Uuid,
  { terms, payout }: { terms: RankRewardTerms; payout: PayoutSettings },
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
  const paid = await grantRankReward(deps, tx, row, {
    sourceRef: `rank-level-up:${row.tierId}`,
    terms,
    payout,
  });
  await settle('granted', paid?.grantId ?? null);
  return paid;
}

export async function settleLevelUps(deps: RankPayoutDeps): Promise<BonusGranted[]> {
  const settings = await readRewardSettings(deps, 'levelUp');
  if (!settings) {
    return [];
  }
  const { terms, payout } = settings;
  const owed = await deps.drizzle.db
    .select({ id: promoRankLevelUp.id })
    .from(promoRankLevelUp)
    .where(isNull(promoRankLevelUp.settledAt))
    .orderBy(asc(promoRankLevelUp.reachedAt))
    .limit(BATCH);

  const granted = await mapConcurrent(owed, 1, async ({ id }) => {
    try {
      const paid = await deps.drizzle.db.transaction(async (tx) =>
        announceGranted(deps, tx, await settleLevelUp(deps, tx, id, { terms, payout })),
      );
      return paid ? [paid] : [];
    } catch (err) {
      deps.logger.error({ err, levelUpId: id }, 'rank level-up payout failed');
      return [];
    }
  });
  return granted.flat();
}
