import { makeNotFoundError, createDomainError, makeConflictError } from '@openora/core/server';

export const AdminUserNotFoundError = makeNotFoundError('AdminUser');

export const NotAnAdminUserError = createDomainError(
  'NotAnAdminUserError',
  () => 'Roles can only be assigned to admin users',
);

export const LastSuperAdminError = makeConflictError(
  'AdminRole',
  'Cannot remove the last active super-admin',
);
