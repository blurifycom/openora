import { makeConflictError } from '@openora/core/server';

export const GameTagNameTakenError = makeConflictError(
  'GameTagNameTakenError',
  'A game tag with this name already exists',
);

export const GameTagSystemDeletionError = makeConflictError(
  'GameTagSystemDeletionError',
  'System game tags cannot be deleted',
);
