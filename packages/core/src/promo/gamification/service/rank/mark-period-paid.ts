import { sql } from 'drizzle-orm';
import { promoRankConfig } from '../../schema/index.js';
import type { RankPeriodKind } from './rank-period-kinds.js';
import type { RankPayoutDeps } from '../shared/deps.js';

export async function markPeriodPaid(deps: RankPayoutDeps, kind: RankPeriodKind, end: Date) {
  await deps.drizzle.db.update(promoRankConfig).set({
    paidThrough: sql`${promoRankConfig.paidThrough} || ${JSON.stringify({ [kind]: end.toISOString() })}::jsonb`,
  });
}
