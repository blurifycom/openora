import { asc } from 'drizzle-orm';
import type { RankChallengeTier } from '../../contract/index.js';
import { promoRankChallengeTier } from '../../schema/index.js';
import { TIER_COLUMNS } from './tier-columns.js';
import type { RankChallengeDeps } from './rank-challenge.types.js';

export async function readChallengeTiers(
  deps: RankChallengeDeps,
): Promise<{ currency: string; tiers: RankChallengeTier[] }> {
  const tiers = await deps.drizzle.db
    .select({ ...TIER_COLUMNS, currency: promoRankChallengeTier.currency })
    .from(promoRankChallengeTier)
    .orderBy(asc(promoRankChallengeTier.position));
  const [lowest] = tiers;
  return {
    currency: lowest?.currency ?? 'USD',
    tiers: tiers.map(({ currency: _currency, ...tier }) => tier),
  };
}
