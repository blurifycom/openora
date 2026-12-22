import { randomUUID } from 'node:crypto';
import {
  findOneOrThrow,
  withAdvisoryXactLock,
  type DrizzleService,
  type DrizzleTx,
} from '@openora/core/server';
import type { ClientMeta, KycResult, KycStatus, KycTier, User } from '@openora/core/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { SubmitKycInput } from '../contract/index.js';
import {
  kycSubmissionClaim,
  kycVerification,
  type KycSubmissionClaim,
  type KycVerification,
} from '../schema/index.js';
import { KycVerificationInProgressError } from './shared/shared.errors.js';

export type KycDb = DrizzleService['db'] | DrizzleTx;

export type KycSubmission = {
  claim: KycSubmissionClaim;
  previous: KycVerification | null;
  input: SubmitKycInput;
  meta?: ClientMeta;
  result: KycResult;
};

export const KYC_SUBMISSION_CLAIM_LIFETIME_SECONDS = 120;

export const KYC_IN_PROGRESS_STATUSES: ReadonlySet<KycStatus> = new Set(['pending', 'not_started']);

export function withKycSubmitLock<T>(
  db: DrizzleService['db'],
  userId: User['id'],
  tier: KycTier,
  fn: (trx: DrizzleTx) => Promise<T>,
) {
  return db.transaction((trx) =>
    withAdvisoryXactLock(trx, `kyc-submit:${userId}:${tier}`, () => fn(trx)),
  );
}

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

export async function refuseLiveKycSubmission(trx: KycDb, userId: User['id'], tier: KycTier) {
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
  if (live) {
    throw new KycVerificationInProgressError();
  }
}

export async function endKycSubmissionClaim(
  db: KycDb,
  { userId, tier, token, expiresAt }: KycSubmissionClaim,
): Promise<{ held: boolean; expiresAt: Date }> {
  const [ended] = await db
    .delete(kycSubmissionClaim)
    .where(
      and(
        eq(kycSubmissionClaim.userId, userId),
        eq(kycSubmissionClaim.tier, tier),
        eq(kycSubmissionClaim.token, token),
      ),
    )
    .returning({ expiresAt: kycSubmissionClaim.expiresAt });
  return { held: ended !== undefined, expiresAt: ended?.expiresAt ?? expiresAt };
}

type KycSubmissionOutcome = Pick<
  KycVerification,
  | 'provider'
  | 'referenceId'
  | 'status'
  | 'documentTypes'
  | 'decisionReason'
  | 'checks'
  | 'decidedAt'
>;

export async function insertKycSubmission(
  trx: KycDb,
  { userId, tier, claimedAt }: KycSubmissionClaim,
  { referenceId, ...outcome }: KycSubmissionOutcome,
  { asLatest }: { asLatest: boolean },
): Promise<KycVerification> {
  const decision = {
    ...outcome,
    triggeredBy: 'submission' as const,
    decisionReceivedAt: new Date(),
  };
  const startedAt = sql`${claimedAt}::timestamptz`;
  const createdAt = asLatest ? sql`clock_timestamp()` : startedAt;
  const rows = await trx
    .insert(kycVerification)
    .values({ ...decision, userId, tier, referenceId, submittedAt: startedAt, createdAt })
    .onConflictDoUpdate({
      target: [kycVerification.userId, kycVerification.referenceId, kycVerification.tier],
      set: { ...decision, ...(asLatest ? { createdAt } : {}) },
    })
    .returning();
  return findOneOrThrow(rows, new Error(`kyc submission ${referenceId} was not written`));
}

export function supersedesKycSubmission(
  latest: KycVerification | null,
  { claim, result }: KycSubmission,
  { held, expiresAt }: { held: boolean; expiresAt: Date },
): boolean {
  if (!latest) {
    return false;
  }
  if (KYC_IN_PROGRESS_STATUSES.has(latest.status)) {
    return !held || latest.referenceId !== result.referenceId;
  }
  if (latest.triggeredBy === 'submission') {
    return latest.createdAt > new Date(claim.claimedAt);
  }
  return latest.status === 'resubmission_requested' && latest.createdAt > expiresAt;
}
