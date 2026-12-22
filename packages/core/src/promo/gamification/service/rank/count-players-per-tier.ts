import { count, eq, asc } from 'drizzle-orm';
import type { RankPlayersEntry } from '../../contract/index.js';
import { promoRankTier, promoPlayerRank } from '../../schema/index.js';
import type { RankDeps } from '../shared/deps.js';

export function countPlayersPerTier(deps: RankDeps): Promise<RankPlayersEntry[]> {
  return deps.drizzle.db
    .select({ tierId: promoRankTier.id, players: count(promoPlayerRank.id) })
    .from(promoRankTier)
    .leftJoin(promoPlayerRank, eq(promoPlayerRank.tierId, promoRankTier.id))
    .groupBy(promoRankTier.id)
    .orderBy(asc(promoRankTier.position));
}
