import { asc } from 'drizzle-orm';
import type { RankLadder } from '../../contract/index.js';
import { promoRankTier } from '../../schema/index.js';
import { RANK_TIER_COLUMNS, toRankLadder, readPeriodicPayout } from './rank.mappers.js';
import type { RankDeps } from './rank.types.js';
import { RankLadderNotConfiguredError } from './rank.errors.js';

export async function getRankLadder(deps: RankDeps): Promise<RankLadder> {
  const tiers = await deps.drizzle.db
    .select({ ...RANK_TIER_COLUMNS, currency: promoRankTier.currency })
    .from(promoRankTier)
    .orderBy(asc(promoRankTier.position));
  const [lowest] = tiers;
  if (!lowest) {
    throw new RankLadderNotConfiguredError('default');
  }
  return toRankLadder(
    lowest.currency,
    tiers,
    deps.periodicBasis,
    await readPeriodicPayout(deps.drizzle.db),
  );
}
