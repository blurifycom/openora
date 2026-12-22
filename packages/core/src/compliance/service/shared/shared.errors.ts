import { makeNotFoundError, makeOwnershipError, makeConflictError } from '@openora/core/server';

export const PlayerNotFoundError = makeNotFoundError('Player');

export const KycResubmissionAlreadyRequestedError = makeConflictError(
  'KycResubmissionAlreadyRequestedError',
  'A resubmission is already requested for this tier',
);

export const KycVerificationInProgressError = makeConflictError(
  'KycVerificationInProgressError',
  'A verification of this tier is in progress and must be closed before a new one can start',
);

export const KycUnderageDecisionLandedError = makeConflictError(
  { name: 'KycUnderageDecisionLandedError', code: 'CONFLICT' },
  'An underage decision was recorded for this player while this request was waiting',
);

export function enhancedKycRefusalCode(err: unknown) {
  if (err instanceof PlayerNotFoundError) {
    return 'player_not_found';
  }
  if (err instanceof KycResubmissionAlreadyRequestedError) {
    return 'already_requested';
  }
  if (err instanceof KycVerificationInProgressError) {
    return 'verification_in_progress';
  }
  if (err instanceof KycUnderageDecisionLandedError) {
    return 'underage_decision_landed';
  }
  throw err;
}

export const LimitNotFoundError = makeNotFoundError('Limit');

export const LimitOwnershipError = makeOwnershipError('Limit');
