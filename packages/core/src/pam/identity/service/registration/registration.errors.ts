import { makeConflictError } from '@openora/core/server';

export const UsernameConflictError = makeConflictError('Username', 'Username is already in use');
