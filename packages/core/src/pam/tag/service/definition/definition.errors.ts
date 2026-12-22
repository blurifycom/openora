import { makeConflictError } from '@openora/core/server';

export const TagKeyConflictError = makeConflictError(
  'TagKeyConflictError',
  'Tag key already exists',
);

export const TagInUseError = makeConflictError(
  'TagInUseError',
  'Tag is still referenced by a player tag or tag rule and cannot be deleted',
);
