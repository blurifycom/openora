import { createDomainError, makeConflictError } from '@openora/core/server';

import {
  GAME_CATEGORY_RULE_MATCH_MAX,
  type GameSearchRuleTooBroadData,
  ADMIN_GAME_RULE_MATCH_MAX,
} from '../../contract/index.js';

export const GameSortConfigInvalidError = createDomainError<[message: string]>(
  'GameSortConfigInvalidError',
  (message) => message,
);

export const GameCategoryRuleInvalidError = createDomainError<[message: string]>(
  'GameCategoryRuleInvalidError',
  (message) => message,
);

export const GameCategoryRuleUnavailableError = createDomainError<[message: string]>(
  'GameCategoryRuleUnavailableError',
  (message) => message,
);

export const GameCategoryRuleTooBroadError = createDomainError<[matchedCount: number]>(
  'GameCategoryRuleTooBroadError',
  (matchedCount) =>
    `The rule matches ${matchedCount} games, exceeding the ${GAME_CATEGORY_RULE_MATCH_MAX}-game cap`,
);

export class GameSearchRuleTooBroadError extends Error {
  readonly data: GameSearchRuleTooBroadData;

  constructor(matchedCount: number) {
    super(
      `The rule filter matches ${matchedCount} games, exceeding the ${ADMIN_GAME_RULE_MATCH_MAX}-game cap`,
    );
    this.name = 'GameSearchRuleTooBroadError';
    this.data = { reason: 'rule_filter_too_broad', matchedCount, max: ADMIN_GAME_RULE_MATCH_MAX };
  }
}

export const GameCategoryRuleRequiredError = createDomainError<[]>(
  'GameCategoryRuleRequiredError',
  () => 'A category in rule mode needs a membershipRule',
);

export const GameCategorySlugTakenError = makeConflictError(
  'GameCategorySlugTakenError',
  'A category with this slug already exists',
);

export const GameCategoryUpdateContendedError = makeConflictError(
  'GameCategoryUpdateContendedError',
  'The category kept changing while its rule was being checked; retry the update',
);

export const CategoryGameNotMemberError = createDomainError<[gameId: string, categoryId: string]>(
  'CategoryGameNotMemberError',
  (gameId, categoryId) => `Game ${gameId} is not a member of category ${categoryId}`,
);

export const GameCategoryNotRuleManagedError = createDomainError<[categoryId: string]>(
  'GameCategoryNotRuleManagedError',
  (categoryId) => `Category ${categoryId} is not in rule mode`,
);

export const GameCategoryMembershipContendedError = createDomainError<[categoryId: string]>(
  'GameCategoryMembershipContendedError',
  (categoryId) => `Category ${categoryId} kept changing while its rule was being evaluated`,
);
