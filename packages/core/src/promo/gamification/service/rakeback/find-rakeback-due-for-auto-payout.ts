import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { promoRakebackAccrual } from '../../schema/index.js';
import { filterDueForAutoPayout } from '../shared/filter-due-for-auto-payout.js';
import type { RakebackClaimDeps } from './rakeback.types.js';

export async function findRakebackDueForAutoPayout(deps: RakebackClaimDeps): Promise<Uuid[]> {
  const owed = await deps.drizzle.db
    .selectDistinct({ userId: promoRakebackAccrual.userId })
    .from(promoRakebackAccrual)
    .where(eq(promoRakebackAccrual.status, 'accrued'));
  return filterDueForAutoPayout(
    deps,
    owed.map((row) => row.userId),
  );
}
