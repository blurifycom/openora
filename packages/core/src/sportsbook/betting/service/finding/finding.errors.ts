import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const SportsbookFindingNotFoundError = makeNotFoundError('SportsbookFinding', 'NOT_FOUND');

export const SportsbookFindingResolvedError = makeConflictError(
  { name: 'SportsbookFindingResolvedError', code: 'CONFLICT' },
  'This finding is already resolved',
  { reason: 'finding_resolved' },
);
