import { makeNotFoundError, createDomainError, makeConflictError } from '@openora/core/server';

export const BannerImageNotFoundError = makeNotFoundError('BannerImage', 'NOT_FOUND');

export const BannerSlotLimitError = createDomainError<[max: number]>(
  { name: 'BannerSlotLimitError', code: 'BAD_REQUEST' },
  (max) => `This banner configuration allows at most ${max} slots`,
  { reason: 'slotLimit' },
);

export const BannerSlotOrderConflictError = makeConflictError(
  { name: 'BannerSlotOrderConflictError', code: 'CONFLICT' },
  'The banner slots have changed. Reload the configuration and try again.',
);

export const BannerImageHostNotAllowedError = createDomainError<[reason: string]>(
  { name: 'BannerImageHostNotAllowedError', code: 'BAD_REQUEST' },
  (reason) => `Banner image URL rejected: ${reason}`,
);
