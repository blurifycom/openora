import { sql, and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { User, KycTier } from '@openora/core/contracts';
import { type KycSubmissionClaim, kycSubmissionClaim } from '../../schema/index.js';
import { KycVerificationInProgressError } from '../shared/shared.errors.js';
import type { KycDb } from './kyc-submission.types.js';

export const KYC_SUBMISSION_CLAIM_LIFETIME_SECONDS = 120;

export async function takeKycSubmissionClaim(
  trx: KycDb,
  userId: User['id'],
  tier: KycTier,
): Promise<KycSubmissionClaim> {
  const lease = {
    token: randomUUID(),
    claimedAt: sql`clock_timestamp()`,
    expiresAt: sql`clock_timestamp() + make_interval(secs => ${KYC_SUBMISSION_CLAIM_LIFETIME_SECONDS})`,
  };
  const [claim] = await trx
    .insert(kycSubmissionClaim)
    .values({ userId, tier, ...lease })
    .onConflictDoUpdate({
      target: [kycSubmissionClaim.userId, kycSubmissionClaim.tier],
      set: lease,
      setWhere: sql`${kycSubmissionClaim.expiresAt} <= clock_timestamp()`,
    })
    .returning();
  if (!claim) {
    throw new KycVerificationInProgressError();
  }
  return claim;
}

export async function endKycSubmissionClaim(
  db: KycDb,
  { userId, tier, token }: KycSubmissionClaim,
): Promise<{ held: boolean }> {
  const [ended] = await db
    .delete(kycSubmissionClaim)
    .where(
      and(
        eq(kycSubmissionClaim.userId, userId),
        eq(kycSubmissionClaim.tier, tier),
        eq(kycSubmissionClaim.token, token),
      ),
    )
    .returning({ held: sql<boolean>`${kycSubmissionClaim.expiresAt} > clock_timestamp()` });
  return ended ?? { held: false };
}
