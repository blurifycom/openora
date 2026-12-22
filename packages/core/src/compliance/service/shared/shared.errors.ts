import { makeConflictError } from '@openora/core/server';

export const KycVerificationInProgressError = makeConflictError(
  'KycVerificationInProgressError',
  'A verification of this tier is in progress and must be closed before a new one can start',
);
