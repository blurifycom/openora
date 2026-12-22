import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const GlobalKycConfigNotFoundError = makeNotFoundError('GlobalKycConfig');

export const GlobalKycConfigVersionConflictError = makeConflictError(
  'GlobalKycConfigVersionConflictError',
  'Global KYC configuration has changed. Refresh and try again.',
  { reason: 'stale_version' },
);
