import { lt } from 'drizzle-orm';
import { promoRankRoundWager } from '../../schema/index.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { SETTLED_COUNTER_AGE_MS } from './settled-counter-age-ms.js';

export async function pruneRoundWagers(deps: RankPayoutDeps, now: Date): Promise<number> {
  const result = await deps.drizzle.db
    .delete(promoRankRoundWager)
    .where(lt(promoRankRoundWager.createdAt, new Date(now.getTime() - SETTLED_COUNTER_AGE_MS)));
  return result.rowCount ?? 0;
}
