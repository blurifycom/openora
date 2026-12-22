import { createDomainError, makeNotFoundError } from '@openora/core/server';

export const GameNotFoundError = makeNotFoundError('Game');

export const GameTagNotFoundError = makeNotFoundError('GameTag');

export const GameCategoryNotFoundError = makeNotFoundError('GameCategory');

export const GameCategoryRuleManagedError = createDomainError<[categoryId: string]>(
  'GameCategoryRuleManagedError',
  (categoryId) =>
    `Category ${categoryId} is populated by a rule; its games cannot be added or removed by hand`,
);
