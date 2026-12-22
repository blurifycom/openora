import { makeConflictError } from '@openora/core/server';

export const ProtectedRoleError = makeConflictError(
  'AdminRole',
  'This role is protected and cannot be modified or deleted',
);
