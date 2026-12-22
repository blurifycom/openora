import { type SQL, eq, and, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListRankPeriodicRewardsInput } from '../../contract/index.js';
import { promoRankPeriodicReward } from '../../schema/index.js';
import type { RankRewardClaimDeps } from '../shared/deps.js';
import { toAdminReward } from './rank.mappers.js';

export async function listRankRewardsForAdmin(
  deps: RankRewardClaimDeps,
  input: ListRankPeriodicRewardsInput,
) {
  const conditions: SQL[] = [];
  if (input.userId) {
    conditions.push(eq(promoRankPeriodicReward.userId, input.userId));
  }
  if (input.status) {
    conditions.push(eq(promoRankPeriodicReward.status, input.status));
  }
  if (input.kind) {
    conditions.push(eq(promoRankPeriodicReward.kind, input.kind));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;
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
