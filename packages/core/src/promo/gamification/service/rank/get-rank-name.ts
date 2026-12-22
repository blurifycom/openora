import { asc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Uuid } from '@openora/core/contracts';
import { promoRankTier, promoPlayerRank } from '../../schema/index.js';
import type { PlayerRankReaderDeps } from '../shared/deps.js';

const lowestTier = alias(promoRankTier, 'lowest_tier');

export async function getRankName(
  deps: PlayerRankReaderDeps,
  userId: Uuid,
): Promise<string | null> {
  const db = deps.drizzle.db;
  const lowest = db
    .select({ name: lowestTier.name })
    .from(lowestTier)
    .orderBy(asc(lowestTier.position))
    .limit(1);
  const [held] = await db
    .select({ name: promoRankTier.name })
    .from(promoPlayerRank)
    .innerJoin(promoRankTier, eq(promoRankTier.id, promoPlayerRank.tierId))
    .where(eq(promoPlayerRank.userId, userId))
    .limit(1);
  if (held) {
    return held.name;
  }
  const [bottom] = await lowest;
  return bottom?.name ?? null;
}
