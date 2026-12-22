import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { type PromoRankChallengeTier, promoRankChallengeClaim } from '../../schema/index.js';

export async function withWinners<T extends Pick<PromoRankChallengeTier, 'id'>>(
  db: DrizzleDb | DrizzleTx,
  tiers: readonly T[],
) {
  const claims = await db
    .select({
      tierId: promoRankChallengeClaim.tierId,
      userId: promoRankChallengeClaim.userId,
      claimedAt: promoRankChallengeClaim.claimedAt,
    })
    .from(promoRankChallengeClaim);
  const byTier = new Map(claims.map((c) => [c.tierId, c]));
  return tiers.map((tier) => {
    const claim = byTier.get(tier.id);
    return {
      ...tier,
      winnerUserId: claim?.userId ?? null,
      claimedAt: claim ? claim.claimedAt.toISOString() : null,
    };
  });
}
