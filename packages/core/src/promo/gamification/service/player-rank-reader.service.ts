import { and, desc, eq, isNull, lte, or } from 'drizzle-orm';
import type { PlayerRankReader, Uuid } from '@openora/core/contracts';
import { MONEY_ZERO, type DrizzleService } from '@openora/core/server';
import { promoPlayerRank, promoRankTier } from '../schema/index.js';

export class PlayerRankReaderService implements PlayerRankReader {
  constructor(private readonly drizzle: DrizzleService) {}

  async getRankName(userId: Uuid): Promise<string | null> {
    const [rank] = await this.drizzle.db
      .select({ name: promoRankTier.name })
      .from(promoRankTier)
      .leftJoin(promoPlayerRank, eq(promoPlayerRank.userId, userId))
      .where(
        or(
          eq(promoRankTier.id, promoPlayerRank.tierId),
          and(isNull(promoPlayerRank.userId), lte(promoRankTier.wagerThreshold, MONEY_ZERO)),
        ),
      )
      .orderBy(desc(promoRankTier.position))
      .limit(1);
    return rank?.name ?? null;
  }
}
