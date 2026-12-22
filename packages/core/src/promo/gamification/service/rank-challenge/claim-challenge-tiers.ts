import { and, inArray, eq, asc } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare } from '@openora/core/server';
import { promoRankChallengeTier, promoRankChallengeClaim } from '../../schema/index.js';
import { TIER_COLUMNS } from './tier-columns.js';

export async function claimChallengeTiers(
  tx: DrizzleTx,
  crossing: { userId: Uuid; currency: string; lifetimeWagered: string; tierIds: Uuid[] },
): Promise<void> {
  const live = await tx
    .select(TIER_COLUMNS)
    .from(promoRankChallengeTier)
    .where(
      and(
        inArray(promoRankChallengeTier.id, crossing.tierIds),
        eq(promoRankChallengeTier.currency, crossing.currency),
      ),
    )
    .orderBy(asc(promoRankChallengeTier.position));
  for (const tier of live) {
    if (moneyCompare(tier.wagerThreshold, crossing.lifetimeWagered) > 0) {
      continue;
    }
    await tx
      .insert(promoRankChallengeClaim)
      .values({
        tierId: tier.id,
        userId: crossing.userId,
        currency: crossing.currency,
        cashAmount: tier.cashAmount,
        physicalItem: tier.physicalItem,
      })
      .onConflictDoNothing({ target: promoRankChallengeClaim.tierId });
  }
}
