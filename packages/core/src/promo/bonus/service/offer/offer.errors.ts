import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const OfferNotFoundError = makeNotFoundError('Offer');

export const OfferKeyTakenError = makeConflictError(
  'OfferKeyTakenError',
  'An offer with this key already exists',
);

export const OfferNotEligibleError = makeConflictError(
  'OfferNotEligibleError',
  'This offer is not open to you',
);

export const OfferClaimedError = makeConflictError(
  'OfferClaimedError',
  'This offer cannot be re-denominated while players hold claims on it',
);

export const InvalidOfferTermsError = createDomainError<[reason: string]>(
  'InvalidOfferTermsError',
  (reason) => reason,
);
