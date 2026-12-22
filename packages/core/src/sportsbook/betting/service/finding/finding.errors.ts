import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const SportsbookFindingNotFoundError = makeNotFoundError('SportsbookFinding');

export const SportsbookFindingResolvedError = makeConflictError(
  'SportsbookFindingResolvedError',
  'This finding is already resolved',
  { reason: 'finding_resolved' },
);
