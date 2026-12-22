import { and, eq, sql } from 'drizzle-orm';
import type { User, KycTier } from '@openora/core/contracts';
import { kycSubmissionClaim } from '../../schema/index.js';
import { KycVerificationInProgressError } from '../shared/shared.errors.js';
import type { KycDb } from './kyc-submission.types.js';

export async function hasLiveKycSubmission(trx: KycDb, userId: User['id'], tier: KycTier) {
  const [live] = await trx
    .select({ token: kycSubmissionClaim.token })
    .from(kycSubmissionClaim)
    .where(
      and(
        eq(kycSubmissionClaim.userId, userId),
        eq(kycSubmissionClaim.tier, tier),
        sql`${kycSubmissionClaim.expiresAt} > clock_timestamp()`,
      ),
    );
  return live !== undefined;
}

export async function refuseLiveKycSubmission(trx: KycDb, userId: User['id'], tier: KycTier) {
  if (await hasLiveKycSubmission(trx, userId, tier)) {
    throw new KycVerificationInProgressError();
  }
}
