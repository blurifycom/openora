import { makeConflictError } from '@openora/core/server';

export const GameTagNameTakenError = makeConflictError(
  { name: 'GameTagNameTakenError', code: 'CONFLICT' },
  'A game tag with this name already exists',
);

export const GameTagSystemDeletionError = makeConflictError(
  { name: 'GameTagSystemDeletionError', code: 'CONFLICT' },
  'System game tags cannot be deleted',
);
