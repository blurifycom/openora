import { eq, inArray } from 'drizzle-orm';
import type { RankLookupEntry } from '../../contract/index.js';
import { type PromoPlayerRank, promoPlayerRank, promoRankTier } from '../../schema/index.js';
import type { RankDeps } from '../shared/deps.js';

export async function lookupRanks(
  deps: RankDeps,
  userIds: readonly PromoPlayerRank['userId'][],
): Promise<RankLookupEntry[]> {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await deps.drizzle.db
    .select({
      userId: promoPlayerRank.userId,
      tierKey: promoRankTier.key,
      tierName: promoRankTier.name,
    })
    .from(promoPlayerRank)
    .leftJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
    .where(inArray(promoPlayerRank.userId, userIds));
  const byUser = new Map(rows.map((row) => [row.userId, row]));
  return userIds.map((userId) => {
    const row = byUser.get(userId);
    return { userId, tierKey: row?.tierKey ?? null, tierName: row?.tierName ?? null };
  });
}
