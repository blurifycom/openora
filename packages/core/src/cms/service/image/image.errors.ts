import { makeNotFoundError, createDomainError, makeConflictError } from '@openora/core/server';

export const BannerImageNotFoundError = makeNotFoundError('BannerImage');

export const BannerSlotLimitError = createDomainError<[max: number]>(
  'BannerSlotLimitError',
  (max) => `This banner configuration allows at most ${max} slots`,
  { reason: 'slotLimit' },
);

export const BannerSlotOrderConflictError = makeConflictError(
  'BannerSlotOrderConflictError',
  'The banner slots have changed. Reload the configuration and try again.',
);

export const BannerImageHostNotAllowedError = createDomainError<[reason: string]>(
  'BannerImageHostNotAllowedError',
  (reason) => `Banner image URL rejected: ${reason}`,
);
