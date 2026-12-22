import { createDomainError, makeConflictError, makeNotFoundError } from '@openora/core/server';

export const RaceNotFoundError = makeNotFoundError('Race', 'NOT_FOUND');

export const RacePositionsInvalidError = createDomainError<[reason: string]>(
  { name: 'RacePositionsInvalidError', code: 'BAD_REQUEST' },
  (reason) => `the race's positions would be invalid: ${reason}`,
);

export const RaceClosedError = makeConflictError(
  { name: 'RaceClosedError', code: 'CONFLICT' },
  'a closed race cannot be edited - standings are already frozen',
);
