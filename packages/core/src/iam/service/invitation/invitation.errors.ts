import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const InvitationNotFoundError = makeNotFoundError('AdminInvitation');

export const InvitationConflictError = makeConflictError(
  'AdminInvitation',
  'Invitation already exists or token invalid',
);
