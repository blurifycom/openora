import { eq, and, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListRankPeriodicRewardsInput } from '../../contract/index.js';
import { promoRankPeriodicReward } from '../../schema/index.js';
import type { RankRewardClaimDeps } from './rank.types.js';
import { toAdminReward } from './rank.mappers.js';

export async function listRankRewardsForAdmin(
  deps: RankRewardClaimDeps,
  input: ListRankPeriodicRewardsInput,
) {
  const where = and(
    input.userId ? eq(promoRankPeriodicReward.userId, input.userId) : undefined,
    input.status ? eq(promoRankPeriodicReward.status, input.status) : undefined,
    input.kind ? eq(promoRankPeriodicReward.kind, input.kind) : undefined,
  );
  const db = deps.drizzle.db;
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(promoRankPeriodicReward)
      .where(where)
      .orderBy(desc(promoRankPeriodicReward.createdAt), desc(promoRankPeriodicReward.id))
      .limit(input.limit)
      .offset(pageToOffset(input.page, input.limit)),
    db.select({ n: count() }).from(promoRankPeriodicReward).where(where),
  ]);
  return {
    items: rows.map(toAdminReward),
    total: Number(total?.n ?? 0),
    page: input.page,
    limit: input.limit,
  };
}
