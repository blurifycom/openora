import { makeConflictError, makeNotFoundError } from '@openora/core/server';

export const TrustedDeviceNotFoundError = makeNotFoundError('Trusted device');

export const SelfTwoFactorResetError = makeConflictError(
  'SelfTwoFactorResetError',
  'An admin cannot reset their own second factor - ask another Super Admin',
);

export const TwoFactorNotEnabledError = makeConflictError(
  'TwoFactorNotEnabledError',
  'This player has no second factor to reset',
);
