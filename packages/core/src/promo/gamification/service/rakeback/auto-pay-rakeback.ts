import { randomUUID } from 'node:crypto';
import type { Uuid } from '@openora/core/contracts';
import { isDueForAutoPayoutLocked } from '../shared/is-due-for-auto-payout-locked.js';
import type { RakebackClaimDeps, RakebackClaimed } from './rakeback.types.js';
import { RakebackNothingToClaimError } from './rakeback.errors.js';
import { settleRakebackClaim } from './settle-rakeback-claim.js';

export async function autoPayRakeback(
  deps: RakebackClaimDeps,
  userId: Uuid,
): Promise<RakebackClaimed | null> {
  try {
    return await deps.drizzle.db.transaction(async (tx) =>
      (await isDueForAutoPayoutLocked(tx, deps.eligibility, deps.exclusions, userId))
        ? settleRakebackClaim(deps, tx, userId, {
            idempotencyKey: `auto:${randomUUID()}`,
            outcome: 'auto_paid',
          })
        : null,
    );
  } catch (err) {
    if (err instanceof RakebackNothingToClaimError) {
      return null;
    }
    throw err;
  }
}
