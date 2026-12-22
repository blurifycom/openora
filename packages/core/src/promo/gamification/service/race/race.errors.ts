import { createDomainError, makeConflictError, makeNotFoundError } from '@openora/core/server';

export const RaceNotFoundError = makeNotFoundError('Race');

export const RacePositionsInvalidError = createDomainError<[reason: string]>(
  'RacePositionsInvalidError',
  (reason) => `the race's positions would be invalid: ${reason}`,
);

export const RaceClosedError = makeConflictError(
  'RaceClosedError',
  'a closed race cannot be edited - standings are already frozen',
);
