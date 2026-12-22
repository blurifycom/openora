import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRankPeriodicReward } from '../../schema/index.js';
import type { RankPeriodKind } from './rank-period-kinds.js';
import type { RankPeriod } from './last-complete-period.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { convertToPayoutCurrency } from './convert-to-payout-currency.js';
import type { PayoutSettings, Claimable } from './rank.types.js';

export async function leaveRewardClaimable(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  owed: { userId: Uuid; currency: string; amount: string },
  { kind, period, tierId }: { kind: RankPeriodKind; period: RankPeriod; tierId: Uuid },
  payout: PayoutSettings,
): Promise<Claimable | null> {
  const paid = await convertToPayoutCurrency(deps, tx, owed, payout);
  const [row] = await tx
    .insert(promoRankPeriodicReward)
    .values({
      userId: owed.userId,
      kind,
      periodKey: period.sourceRef,
      periodStart: period.start,
      periodEnd: period.end,
      tierId,
      ladderCurrency: owed.currency,
      ladderAmount: owed.amount,
      currency: paid.currency,
      amount: paid.amount,
    })
    .onConflictDoNothing()
    .returning({ id: promoRankPeriodicReward.id, amount: promoRankPeriodicReward.amount });
  if (!row) {
    return null;
  }
  const claimable: Claimable = {
    userId: owed.userId,
    rewardId: row.id,
    kind,
    periodKey: period.sourceRef,
    currency: paid.currency,
    amount: row.amount,
  };
  await deps.events.emitInTransaction(tx, 'promo.rank.reward.claimable', claimable);
  return claimable;
}
