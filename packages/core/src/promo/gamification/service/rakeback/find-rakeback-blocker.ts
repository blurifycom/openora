import type { Uuid } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import type { RakebackClaimBlocker } from '../../contract/index.js';
import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';
import type { RakebackClaimDeps } from './rakeback.types.js';

export async function findRakebackBlocker(
  deps: RakebackClaimDeps,
  userId: Uuid,
  totals: { unclaimed: unknown[]; referenceTotal: string },
): Promise<RakebackClaimBlocker | null> {
  const blocked = await cashClaimBlocker(deps.drizzle.db, deps.eligibility, userId, {
    lock: false,
  });
  if (blocked !== null) {
    return blocked;
  }
  if (totals.unclaimed.length === 0) {
    return 'nothing_to_claim';
  }
  if (moneyCompare(totals.referenceTotal, deps.claimMinimum) < 0) {
    return 'below_minimum';
  }
  return null;
}
