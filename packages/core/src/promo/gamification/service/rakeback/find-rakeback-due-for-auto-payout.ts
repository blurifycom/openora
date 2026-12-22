import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import { promoRakebackAccrual } from '../../schema/index.js';
import { autoPayoutCandidates } from '../shared/auto-payout-candidates.js';
import { isDueForAutoPayout } from '../shared/is-due-for-auto-payout.js';
import type { RakebackClaimDeps } from './rakeback.types.js';

const AUTO_PAYOUT_CHECK_CONCURRENCY = 10;

export async function findRakebackDueForAutoPayout(deps: RakebackClaimDeps): Promise<Uuid[]> {
  const owed = await deps.drizzle.db
    .selectDistinct({ userId: promoRakebackAccrual.userId })
    .from(promoRakebackAccrual)
    .where(eq(promoRakebackAccrual.status, 'accrued'));
  const rows = await autoPayoutCandidates(
    deps.eligibility,
    owed.map((row) => row.userId),
  );
  const due = await mapConcurrent(rows, AUTO_PAYOUT_CHECK_CONCURRENCY, (row) =>
    isDueForAutoPayout(deps.exclusions, row.userId, row.status),
  );
  return rows.filter((_, index) => due[index]).map((row) => row.userId);
}
