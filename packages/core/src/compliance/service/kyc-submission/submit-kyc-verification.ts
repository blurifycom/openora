import { type User, ClientMeta, type KycTier } from '@openora/core/contracts';
import type { SubmitKycInput } from '../../contract/index.js';
import { applyStandingStatus } from '../kyc-decision/apply-standing-status.js';
import { applyVendorDateOfBirth } from '../kyc-decision/apply-vendor-date-of-birth.js';
import { emitKycUpdated } from '../kyc-decision/emit-kyc-updated.js';
import { gateVendorDecision } from '../kyc-decision/gate-vendor-decision.js';
import { isDecided } from '../kyc-decision/is-decided.js';
import {
  readVendorDateOfBirth,
  type VendorDateOfBirth,
} from '../kyc-decision/vendor-date-of-birth.js';
import { endKycSubmissionClaim, takeKycSubmissionClaim } from './take-kyc-submission-claim.js';
import { withKycSubmitLock } from './with-kyc-submit-lock.js';
import { KYC_IN_PROGRESS_STATUSES } from './is-standing-kyc-verification.js';
import {
  type KycSubmission,
  type KycDb,
  type RecordedKycSubmission,
} from './kyc-submission.types.js';
import { supersedesKycSubmission } from './supersedes-kyc-submission.js';
import { closeSupersededKycSubmission, insertKycSubmission } from './insert-kyc-submission.js';
import { type KycDeps, kycLogger } from '../kyc/deps.js';
import { kycProvider } from '../kyc/kyc-provider.js';
import { toKycDto } from '../kyc/to-kyc-dto.js';
import {
  underageHolds,
  latestVerification,
  type UnderageHolds,
  lockPlayerRow,
  underageLandedSince,
} from '../shared/underage-holds.js';

export async function submitKycVerification(
  deps: KycDeps,
  userId: User['id'],
  input: SubmitKycInput,
  meta?: ClientMeta,
) {
  const heldBefore = await underageHolds(deps.drizzle.db, [userId]);
  const opened = await openSubmission(deps, userId, input.tier);
  if (!opened.claim) {
    return { ...toKycDto(opened.previous), verificationUrl: undefined };
  }
  const { claim } = opened;
  try {
    const result = await deps.kycAdapter.submit(
      userId,
      input.documents.map((d) => ({ type: d.type, frontUrl: d.frontUrl, backUrl: d.backUrl })),
      input.tier,
    );
    return await recordSubmission(deps, { claim, input, meta, result }, heldBefore);
  } catch (err) {
    await endKycSubmissionClaim(deps.drizzle.db, claim).catch((releaseErr: unknown) =>
      kycLogger.error({ err: releaseErr, userId, tier: input.tier }, 'kyc claim release failed'),
    );
    throw err;
  }
}

function openSubmission(deps: KycDeps, userId: User['id'], tier: KycTier) {
  return withKycSubmitLock(deps.drizzle.db, userId, tier, async (trx) => {
    const previous = await latestVerification(trx, userId, tier);
    if (previous && KYC_IN_PROGRESS_STATUSES.has(previous.status)) {
      kycLogger.info(
        { userId, tier, existingId: previous.id },
        'kyc submit collapsed onto an in-flight session',
      );
      return { claim: null, previous };
    }
    return { claim: await takeKycSubmissionClaim(trx, userId, tier) };
  });
}

function recordSubmission(
  deps: KycDeps,
  { claim, input, result, meta }: KycSubmission,
  heldBefore: UnderageHolds,
) {
  const { userId, tier } = claim;
  const dob = readVendorDateOfBirth(deps, result.referenceId, result.dateOfBirth);
  return withKycSubmitLock(deps.drizzle.db, userId, tier, async (trx) => {
    const ended = await endKycSubmissionClaim(trx, claim);
    await lockPlayerRow(trx, userId);
    const latest = await latestVerification(trx, userId, tier);
    const superseded =
      (await supersedesKycSubmission(trx, latest, claim, ended)) ||
      (await underageLandedSince(trx, userId, heldBefore));
    const { status, reason } = gateVendorDecision(result.status, result.checks, dob);
    const outcome = {
      provider: kycProvider(deps),
      referenceId: result.referenceId,
      status,
      documentTypes: input.documents.map((d) => d.type),
      decisionReason: reason ?? null,
      checks: result.checks ?? null,
      decidedAt: isDecided(status) ? new Date() : null,
    };
    if (superseded && !dob.underage) {
      kycLogger.warn(
        { userId, tier, referenceId: result.referenceId, latestReferenceId: latest?.referenceId },
        'kyc submission result closed: a later verification or an underage decision stands',
      );
      const closed = await closeSupersededKycSubmission(trx, claim, outcome);
      return { ...toKycDto(latest ?? closed), verificationUrl: undefined };
    }
    const row = await insertKycSubmission(trx, claim, outcome, { asLatest: dob.underage });
    await announceSubmission(deps, trx, { previous: latest, row, meta }, dob);
    return { ...toKycDto(row), verificationUrl: result.verificationUrl };
  });
}

async function announceSubmission(
  deps: KycDeps,
  trx: KycDb,
  { previous, row, meta }: RecordedKycSubmission,
  dob: VendorDateOfBirth,
) {
  const { userId, tier, status, referenceId } = row;
  const attribution = { actorId: null, source: 'vendor' as const };
  const playerTransition = await applyStandingStatus(deps, trx, row, attribution);
  await emitKycUpdated(deps, trx, {
    ...attribution,
    userId,
    tier,
    status,
    previousStatus: previous?.status ?? null,
    playerTransition,
    reason: row.decisionReason,
  });
  const playerId =
    playerTransition?.playerId ?? (await deps.identityReader.getPlayerIdByUserId(userId, trx));
  await deps.events.emitInTransaction(trx, 'compliance.kyc.submitted', {
    userId,
    playerId,
    referenceId,
    provider: kycProvider(deps),
    tier,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  await applyVendorDateOfBirth(deps, trx, {
    dob,
    signal: { userId, playerId, referenceId, tier },
    approvals: status === 'approved' ? [row] : [],
  });
}
