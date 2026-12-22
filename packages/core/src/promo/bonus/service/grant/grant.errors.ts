import { makeConflictError, makeNotFoundError } from '@openora/core/server';

export const WagerWeightProfileNotFoundError = makeNotFoundError('WagerWeightProfile');

export const GrantConflictError = makeConflictError(
  'GrantConflictError',
  'A different grant already exists for this source reference',
);

export const UnusableWeightProfileError = makeConflictError(
  'UnusableWeightProfileError',
  'This weight profile has no positive weight, so no wager could ever progress a grant on it',
);

export const GrantNotForfeitableError = makeConflictError(
  { name: 'GrantNotForfeitableError', code: 'CONFLICT' },
  'This bonus is no longer live, so there is nothing to forfeit',
);

export const GrantNotFoundError = makeNotFoundError('Grant', 'NOT_FOUND');

export const GrantNotActivatableError = makeConflictError(
  { name: 'GrantNotActivatableError', code: 'CONFLICT' },
  'Only a pending bonus inside its claim window can be activated',
  { code: 'BONUS_NOT_ACTIVATABLE' },
);

export const GrantActivationRestrictedError = makeConflictError(
  { name: 'GrantActivationRestrictedError', code: 'CONFLICT' },
  'Your account cannot start a bonus right now',
  { code: 'BONUS_PLAY_RESTRICTED' },
);

export const PlayerForfeitNotAllowedError = makeConflictError(
  { name: 'PlayerForfeitNotAllowedError', code: 'FORBIDDEN' },
  'This bonus can only be forfeited by support',
);
