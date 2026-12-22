import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const OfferNotFoundError = makeNotFoundError('Offer', 'NOT_FOUND');

export const OfferKeyTakenError = makeConflictError(
  { name: 'OfferKeyTakenError', code: 'CONFLICT' },
  'An offer with this key already exists',
);

export const OfferNotEligibleError = makeConflictError(
  { name: 'OfferNotEligibleError', code: 'CONFLICT' },
  'This offer is not open to you',
);

export const OfferClaimedError = makeConflictError(
  { name: 'OfferClaimedError', code: 'CONFLICT' },
  'This offer cannot be re-denominated while players hold claims on it',
);

export const InvalidOfferTermsError = createDomainError<[reason: string]>(
  { name: 'InvalidOfferTermsError', code: 'UNPROCESSABLE_CONTENT' },
  (reason) => reason,
);
