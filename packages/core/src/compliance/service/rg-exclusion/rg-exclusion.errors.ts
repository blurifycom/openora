import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const ExclusionNotFoundError = makeNotFoundError('Exclusion');

export const ActiveExclusionError = makeConflictError(
  'ActiveExclusionError',
  'An active exclusion of this kind already exists for this player',
);

export const PermanentExclusionLiftError = makeConflictError(
  'PermanentExclusionLiftError',
  'A permanent self-exclusion cannot be lifted',
);

export const CoolingOffLiftDisabledError = makeConflictError(
  'CoolingOffLiftDisabledError',
  'A cooling-off cannot be ended early on this platform',
);

export const ExclusionPeriodNotElapsedError = makeConflictError(
  'ExclusionPeriodNotElapsedError',
  'The self-exclusion cannot be lifted until its period and the reactivation wait have both passed',
);
