import { sql } from 'drizzle-orm';
import { findOneOrThrow } from '@openora/core/server';
import {
  type KycSubmissionClaim,
  type KycVerificationRow,
  kycVerification,
} from '../../schema/index.js';
import { SUPERSEDED_REASON } from './is-standing-kyc-verification.js';
import type { KycDb, KycSubmissionOutcome } from './kyc-submission.types.js';

export async function insertKycSubmission(
  trx: KycDb,
  { userId, tier, claimedAt }: KycSubmissionClaim,
  { referenceId, ...outcome }: KycSubmissionOutcome,
  { asLatest }: { asLatest: boolean },
): Promise<KycVerificationRow> {
  const startedAt = sql`${claimedAt}::timestamptz`;
  const decision = {
    ...outcome,
    triggeredBy: 'submission' as const,
    decisionReceivedAt: outcome.decidedAt ?? startedAt,
  };
  const createdAt = asLatest ? sql`clock_timestamp()` : startedAt;
  const rows = await trx
    .insert(kycVerification)
    .values({ ...decision, userId, tier, referenceId, submittedAt: startedAt, createdAt })
    .onConflictDoUpdate({
      target: [kycVerification.userId, kycVerification.referenceId, kycVerification.tier],
      set: {
        ...decision,
        createdAt: sql`greatest(${kycVerification.createdAt}, excluded.created_at)`,
      },
    })
    .returning();
  return findOneOrThrow(rows, new Error(`kyc submission ${referenceId} was not written`));
}

export async function closeSupersededKycSubmission(
  trx: KycDb,
  { userId, tier, claimedAt }: KycSubmissionClaim,
  { referenceId, ...outcome }: KycSubmissionOutcome,
): Promise<KycVerificationRow> {
  const submittedAt = new Date(claimedAt);
  const rows = await trx
    .insert(kycVerification)
    .values({
      ...outcome,
      userId,
      tier,
      referenceId,
      status: 'rejected',
      decisionReason: SUPERSEDED_REASON,
      decidedAt: new Date(),
      triggeredBy: 'submission',
      submittedAt,
      createdAt: submittedAt,
    })
    .onConflictDoUpdate({
      target: [kycVerification.userId, kycVerification.referenceId, kycVerification.tier],
      set: { referenceId },
    })
    .returning();
  return findOneOrThrow(rows, new Error(`kyc submission ${referenceId} was not closed`));
}
