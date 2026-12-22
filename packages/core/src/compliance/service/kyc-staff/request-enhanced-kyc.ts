import type { User } from '@openora/core/contracts';
import { KYC_IN_PROGRESS_STATUSES } from '../kyc-submission/is-standing-kyc-verification.js';
import type { KycDeps } from '../kyc/deps.js';
import {
  KycResubmissionAlreadyRequestedError,
  KycVerificationInProgressError,
} from '../shared/shared.errors.js';
import { latestVerification } from '../shared/underage-holds.js';
import { lockedResubmissionRequest } from './request-kyc-resubmission.js';

export async function assertEnhancedKycRequestable(deps: KycDeps, userId: User['id']) {
  const latest = await latestVerification(deps.drizzle.db, userId, 'advanced');
  if (latest?.status === 'resubmission_requested') {
    throw new KycResubmissionAlreadyRequestedError();
  }
  if (latest && KYC_IN_PROGRESS_STATUSES.has(latest.status)) {
    throw new KycVerificationInProgressError();
  }
}

export async function requestEnhancedKyc(
  deps: KycDeps,
  {
    userId,
    reason,
    actorId,
  }: {
    userId: User['id'];
    reason: string;
    actorId: User['id'];
  },
) {
  const { changed } = await lockedResubmissionRequest(deps, {
    userId,
    tier: 'advanced',
    reason,
    actorId,
  });
  return { changed };
}
