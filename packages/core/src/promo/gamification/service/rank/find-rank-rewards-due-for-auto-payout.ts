import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import { promoRankPeriodicReward } from '../../schema/index.js';
import { autoPayoutCandidates } from '../shared/auto-payout-candidates.js';
import { isDueForAutoPayout } from '../shared/is-due-for-auto-payout.js';
import type { RankRewardClaimDeps } from '../shared/deps.js';

const AUTO_PAYOUT_CHECK_CONCURRENCY = 10;

export async function findRankRewardsDueForAutoPayout(deps: RankRewardClaimDeps): Promise<Uuid[]> {
  const owed = await deps.drizzle.db
    .selectDistinct({ userId: promoRankPeriodicReward.userId })
    .from(promoRankPeriodicReward)
    .where(eq(promoRankPeriodicReward.status, 'claimable'));
  const rows = await autoPayoutCandidates(
    deps.eligibility,
    owed.map((row) => row.userId),
  );
  const due = await mapConcurrent(rows, AUTO_PAYOUT_CHECK_CONCURRENCY, (row) =>
    isDueForAutoPayout(deps.exclusions, row.userId, row.status),
  );
  return rows.filter((_, index) => due[index]).map((row) => row.userId);
}
