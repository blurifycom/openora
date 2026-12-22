import { alreadyInUseError, makeNotFoundError, makeConflictError } from '@openora/core/server';

export const TagAlreadyInUseError = alreadyInUseError('Tag');

export const TagAssignmentNotFoundError = makeNotFoundError('Tag Assignment');

export const TagRemovalReasonRequiredError = makeConflictError(
  'TagRemovalReasonRequiredError',
  'A removal reason is required for sticky tags',
);

export const PlayerNotFoundError = makeNotFoundError('Player');

export const AmlSubjectMismatchError = makeConflictError(
  'AmlSubjectMismatchError',
  'The AML result names a player that does not belong to its user',
);

export const PlayerNotEligibleForTagError = makeConflictError(
  'PlayerNotEligibleForTagError',
  'Player is not eligible for this tag',
);
