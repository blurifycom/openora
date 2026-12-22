import { makeConflictError, makeNotFoundError } from '@openora/core/server';

export const TrustedDeviceNotFoundError = makeNotFoundError('Trusted device', 'NOT_FOUND');

export const SelfTwoFactorResetError = makeConflictError(
  { name: 'SelfTwoFactorResetError', code: 'CONFLICT' },
  'An admin cannot reset their own second factor - ask another Super Admin',
);

export const TwoFactorNotEnabledError = makeConflictError(
  { name: 'TwoFactorNotEnabledError', code: 'CONFLICT' },
  'This player has no second factor to reset',
);
