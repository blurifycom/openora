import type { User, KycTier } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import type { BulkApproveKycResult } from '../../contract/index.js';
import { type KycDeps, kycLogger } from '../kyc/deps.js';
import { KycUnderageDecisionLandedError } from '../shared/shared.errors.js';
import { underageHolds } from '../shared/underage-holds.js';
import { decideOverride } from './override-kyc-status.js';

const BULK_APPROVE_CONCURRENCY = 10;

export async function bulkApproveKyc(
  deps: KycDeps,
  {
    userIds,
    tier,
    reason,
    actorId,
  }: { userIds: User['id'][]; tier: KycTier; reason: string; actorId: User['id'] },
): Promise<BulkApproveKycResult[]> {
  const heldBefore = await underageHolds(deps.drizzle.db, userIds);
  return mapConcurrent(userIds, BULK_APPROVE_CONCURRENCY, async (userId) => {
    try {
      await decideOverride(deps, {
        userId,
        tier,
        status: 'approved',
        reason,
        actorId,
        heldBefore,
      });
      return { userId, success: true, error: null };
    } catch (err) {
      kycLogger.error({ err, userId }, 'bulk KYC approve failed for player');
      const error =
        err instanceof KycUnderageDecisionLandedError ? err.message : 'Failed to approve KYC';
      return { userId, success: false, error };
    }
  });
}
