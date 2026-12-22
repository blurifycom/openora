import { makeConflictError, makeNotFoundError } from '@openora/core/server';

export const WagerWeightProfileNameTakenError = makeConflictError(
  'WagerWeightProfileNameTakenError',
  'a wagering weight profile already goes by that name',
);

export const WeightProfileNotFoundError = makeNotFoundError('WagerWeightProfile');
