import type { User, KycTier, Player } from '@openora/core/contracts';
import { emitKycUpdated } from '../kyc-decision/emit-kyc-updated.js';
import { type KycDb } from '../kyc-submission/kyc-submission.types.js';
import { refuseLiveKycSubmission } from '../kyc-submission/has-live-kyc-submission.js';
import { KYC_IN_PROGRESS_STATUSES } from '../kyc-submission/is-standing-kyc-verification.js';
import type { KycDeps } from '../kyc/deps.js';
import { KycVerificationNotFoundError } from '../kyc/kyc.errors.js';
import { toKycDto } from '../kyc/to-kyc-dto.js';
import { KycVerificationInProgressError } from '../shared/shared.errors.js';
import { withStaffDecisionLock, latestVerification } from '../shared/underage-holds.js';
import { applyManualDecision } from './apply-manual-decision.js';

export async function requestKycResubmission(
  deps: KycDeps,
  {
    userId,
    tier,
    reason,
    actorId,
  }: { userId: User['id']; tier: KycTier; reason: string; actorId: User['id'] },
) {
  const outcome = await lockedResubmissionRequest(deps, { userId, tier, reason, actorId });
  if (!outcome.row) {
    throw new KycVerificationNotFoundError(userId);
  }
  return outcome.row;
}

export function lockedResubmissionRequest(
  deps: KycDeps,
  params: {
    userId: User['id'];
    tier: KycTier;
    reason: string;
    actorId: User['id'];
  },
) {
  return withStaffDecisionLock(deps.drizzle.db, params, (trx, current) =>
    applyResubmissionRequest(deps, trx, current, params),
  );
}

async function applyResubmissionRequest(
  deps: KycDeps,
  trx: KycDb,
  current: Pick<Player, 'kycStatus'>,
  {
    userId,
    tier,
    reason,
    actorId,
  }: {
    userId: User['id'];
    tier: KycTier;
    reason: string;
    actorId: User['id'];
  },
) {
  await refuseLiveKycSubmission(trx, userId, tier);
  const latest = await latestVerification(trx, userId, tier);
  const currentStatus = tier === 'basic' ? current.kycStatus : latest?.status;
  if (currentStatus === 'resubmission_requested') {
    return { row: latest ? toKycDto(latest) : null, changed: false };
  }
  if (latest && KYC_IN_PROGRESS_STATUSES.has(latest.status)) {
    throw new KycVerificationInProgressError();
  }
  const applied = await applyManualDecision(deps, trx, {
    userId,
    tier,
    status: 'resubmission_requested',
    reason,
    actorId,
    referenceIdPrefix: 'manual-resubmit',
    decidedAt: null,
  });
  await emitKycUpdated(deps, trx, {
    userId,
    tier,
    status: 'resubmission_requested',
    previousStatus: currentStatus ?? null,
    playerTransition: applied.playerTransition,
    actorId,
    reason,
    source: 'manual',
  });
  return { row: applied.row, changed: true };
}
