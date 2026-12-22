import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const SessionNotFoundError = makeNotFoundError('Session');

export const CurrentSessionRevokeError = makeConflictError(
  'CurrentSessionRevokeError',
  'The current session cannot be revoked - sign out instead',
);
