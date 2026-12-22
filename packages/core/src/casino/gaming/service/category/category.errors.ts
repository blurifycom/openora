import { createDomainError, makeConflictError } from '@openora/core/server';

import {
  GAME_CATEGORY_RULE_MATCH_MAX,
  type GameSearchRuleTooBroadData,
  ADMIN_GAME_RULE_MATCH_MAX,
} from '../../contract/index.js';

export const GameSortConfigInvalidError = createDomainError<[message: string]>(
  { name: 'GameSortConfigInvalidError', code: 'BAD_REQUEST' },
  (message) => message,
);

export const GameCategoryRuleInvalidError = createDomainError<[message: string]>(
  { name: 'GameCategoryRuleInvalidError', code: 'BAD_REQUEST' },
  (message) => message,
);

export const GameCategoryRuleUnavailableError = createDomainError<[message: string]>(
  { name: 'GameCategoryRuleUnavailableError', code: 'SERVICE_UNAVAILABLE' },
  (message) => message,
);

export const GameCategoryRuleTooBroadError = createDomainError<[matchedCount: number]>(
  { name: 'GameCategoryRuleTooBroadError', code: 'BAD_REQUEST' },
  (matchedCount) =>
    `The rule matches ${matchedCount} games, exceeding the ${GAME_CATEGORY_RULE_MATCH_MAX}-game cap`,
);

export const GameSearchRuleTooBroadError = createDomainError<
  [matchedCount: number],
  GameSearchRuleTooBroadData
>(
  { name: 'GameSearchRuleTooBroadError', code: 'BAD_REQUEST' },
  (matchedCount) =>
    `The rule filter matches ${matchedCount} games, exceeding the ${ADMIN_GAME_RULE_MATCH_MAX}-game cap`,
  (matchedCount) => ({
    reason: 'rule_filter_too_broad',
    matchedCount,
    max: ADMIN_GAME_RULE_MATCH_MAX,
  }),
);

export const GameCategoryRuleRequiredError = createDomainError<[]>(
  { name: 'GameCategoryRuleRequiredError', code: 'BAD_REQUEST' },
  () => 'A category in rule mode needs a membershipRule',
);

export const GameCategorySlugTakenError = makeConflictError(
  { name: 'GameCategorySlugTakenError', code: 'CONFLICT' },
  'A category with this slug already exists',
);

export const GameCategoryUpdateContendedError = makeConflictError(
  { name: 'GameCategoryUpdateContendedError', code: 'CONFLICT' },
  'The category kept changing while its rule was being checked; retry the update',
);

export const CategoryGameNotMemberError = createDomainError<[gameId: string, categoryId: string]>(
  { name: 'CategoryGameNotMemberError', code: 'BAD_REQUEST' },
  (gameId, categoryId) => `Game ${gameId} is not a member of category ${categoryId}`,
);

export const GameCategoryNotRuleManagedError = createDomainError<[categoryId: string]>(
  { name: 'GameCategoryNotRuleManagedError', code: 'CONFLICT' },
  (categoryId) => `Category ${categoryId} is not in rule mode`,
);

export const GameCategoryMembershipContendedError = createDomainError<[categoryId: string]>(
  { name: 'GameCategoryMembershipContendedError', code: 'CONFLICT' },
  (categoryId) => `Category ${categoryId} kept changing while its rule was being evaluated`,
);
