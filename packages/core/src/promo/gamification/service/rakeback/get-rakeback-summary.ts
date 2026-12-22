import type { Uuid } from '@openora/core/contracts';
import type { RakebackSummary } from '../../contract/index.js';
import { unclaimedRakeback } from './unclaimed-rakeback.js';
import { claimedByCurrency } from './claimed-by-currency.js';
import type { RakebackClaimDeps } from './rakeback.types.js';
import { findRakebackBlocker } from './find-rakeback-blocker.js';

export async function getRakebackSummary(
  deps: RakebackClaimDeps,
  userId: Uuid,
): Promise<RakebackSummary> {
  const db = deps.drizzle.db;
  const totals = await unclaimedRakeback(db, deps.rates, deps.referenceCurrency, userId);
  return {
    ...totals,
    claimMinimum: deps.claimMinimum,
    claimBlockedBy: await findRakebackBlocker(deps, userId, totals),
    lifetimeClaimed: await claimedByCurrency(db, userId),
  };
}
