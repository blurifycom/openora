import { makeConflictError, makeNotFoundError } from '@openora/core/server';

export const WagerWeightProfileNameTakenError = makeConflictError(
  { name: 'WagerWeightProfileNameTakenError', code: 'CONFLICT' },
  'a wagering weight profile already goes by that name',
);

export const WeightProfileNotFoundError = makeNotFoundError('WagerWeightProfile', 'NOT_FOUND');
