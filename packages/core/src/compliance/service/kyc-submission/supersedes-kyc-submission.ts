import type { KycVerificationRow, KycSubmissionClaim } from '../../schema/index.js';
import { hasLiveKycSubmission } from './has-live-kyc-submission.js';
import { isHeldUnderage } from './is-standing-kyc-verification.js';
import type { KycDb } from './kyc-submission.types.js';

export async function supersedesKycSubmission(
  trx: KycDb,
  latest: KycVerificationRow | null,
  { userId, tier, claimedAt }: KycSubmissionClaim,
  { held }: { held: boolean },
): Promise<boolean> {
  if (latest && latest.createdAt > new Date(claimedAt)) {
    return !held || isHeldUnderage(latest);
  }
  return !held && (await hasLiveKycSubmission(trx, userId, tier));
}
