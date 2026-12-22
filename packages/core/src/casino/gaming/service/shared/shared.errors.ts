import { createDomainError, makeNotFoundError } from '@openora/core/server';

export const GameNotFoundError = makeNotFoundError('Game', 'NOT_FOUND');

export const GameTagNotFoundError = makeNotFoundError('GameTag', 'NOT_FOUND');

export const GameCategoryNotFoundError = makeNotFoundError('GameCategory');

export const GameCategoryRuleManagedError = createDomainError<[categoryId: string]>(
  { name: 'GameCategoryRuleManagedError', code: 'CONFLICT' },
  (categoryId) =>
    `Category ${categoryId} is populated by a rule; its games cannot be added or removed by hand`,
);
