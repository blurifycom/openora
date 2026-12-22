import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const RoleNotFoundError = makeNotFoundError('AdminRole');

export const NotSuperAdminError = createDomainError(
  'NotSuperAdminError',
  () => 'Super-admin access required',
);
