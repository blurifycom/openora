import { makeConflictError } from '@openora/core/server';

export const UsernameConflictError = makeConflictError(
  { name: 'Username', code: 'CONFLICT' },
  'Username is already in use',
);
