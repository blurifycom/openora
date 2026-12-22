import { eq } from 'drizzle-orm';
import { MONEY_ZERO } from '@openora/core/server';
import type { PlayerRank } from '../../contract/index.js';
import { type PromoPlayerRank, promoPlayerRank } from '../../schema/index.js';
import type { RankDeps } from '../shared/deps.js';
import { getRankLadder } from './get-rank-ladder.js';
import { tierFor } from './tier-for.js';

export async function getPlayerRank(
  deps: RankDeps,
  userId: PromoPlayerRank['userId'],
): Promise<PlayerRank> {
  const ladder = await getRankLadder(deps);
  const [row] = await deps.drizzle.db
    .select({ lifetimeWagered: promoPlayerRank.lifetimeWagered, tierId: promoPlayerRank.tierId })
    .from(promoPlayerRank)
    .where(eq(promoPlayerRank.userId, userId));
  const lifetimeWagered = row?.lifetimeWagered ?? MONEY_ZERO;
  return {
    currency: ladder.currency,
    periodicBasis: ladder.periodicBasis,
    periodicPayout: ladder.periodicPayout,
    lifetimeWagered,
    tierId: row?.tierId ?? tierFor(ladder.tiers, lifetimeWagered)?.id ?? null,
    tiers: ladder.tiers,
  };
}
