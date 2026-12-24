import { catalogContract, catalogAdminContract } from './catalog.js';
import { categoryContract, categoryAdminContract } from './category.js';
import { favoriteContract } from './favorite.js';
import { providerContract, providerAdminContract } from './provider.js';
import { roundContract } from './round.js';
import { tagAdminContract } from './tag.js';

export {
  GameReviewDecisionSchema,
  GameReviewStatusSchema,
  GameTypeSchema,
} from '@openora/core/contracts';
export { GameProviderSummarySchema } from '@openora/core/contracts';
export { GameProviderAggregatorMappingSchema } from '@openora/core/contracts';
export { GameCategorySummarySchema } from '@openora/core/contracts';
export { GameCategorySummaryWithTranslationsSchema } from '@openora/core/contracts';
export { GameCategoryTranslationsSchema } from '@openora/core/contracts';
export {
  GameSortDirectionSchema,
  GameSortKeySchema,
  GameSortParamsSchema,
} from '@openora/core/contracts';
export { GameCategoryMembershipModeSchema, GameCategoryRuleSchema } from '@openora/core/contracts';
export {
  GameTagMetadataSchema,
  GameTagSummarySchema,
  GameTagTypeSchema,
  GameTagVisibilitySchema,
} from '@openora/core/contracts';
export * from './agent-tools.js';
export * from './round.js';
export * from './catalog.js';
export {
  CatalogSlugSchema,
  LEDGER_GAME_RECONCILE_QUEUE,
  LedgerGameReconcileJobSchema,
  LEDGER_GAME_RECONCILE_INTERVAL_MS,
  UNANSWERED_LAUNCH_QUEUE,
  UnansweredLaunchJobSchema,
  UNANSWERED_LAUNCH_INTERVAL_MS,
  LAUNCH_ANSWER_WAIT_MS,
  UNANSWERED_LAUNCH_BATCH,
  SYSTEM_ACTOR_ID,
  GAMES_CREATED_EVENT_BATCH,
  GAMES_CHANGED_EVENT_BATCH,
} from './shared.js';
export * from './favorite.js';
export * from './provider.js';
export * from './category.js';
export * from './tag.js';

export const gamingContract = {
  ...catalogContract,
  ...categoryContract,
  ...favoriteContract,
  ...providerContract,
  ...roundContract,
};

export const gamingAdminContract = {
  ...catalogAdminContract,
  ...categoryAdminContract,
  ...providerAdminContract,
  ...tagAdminContract,
};
