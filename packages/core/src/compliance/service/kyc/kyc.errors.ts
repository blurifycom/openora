import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const KycVerificationNotFoundError = makeNotFoundError('KycVerification');

export const KycReferenceUnknownError = createDomainError<[referenceId: string]>(
  'KycReferenceUnknownError',
  (referenceId) => `no kyc_verification is recorded for referenceId ${referenceId}`,
);

export const KycReferenceOwnerMismatchError = createDomainError<[referenceId: string]>(
  'KycReferenceOwnerMismatchError',
  (referenceId) =>
    `kyc_verification rows sharing referenceId ${referenceId} belong to different users`,
);

export const KycReferenceTierMismatchError = createDomainError<[referenceId: string]>(
  'KycReferenceTierMismatchError',
  (referenceId) =>
    `webhook-supplied tier and resolveDecision-supplied tier disagree for referenceId ${referenceId}`,
);
