import * as z from 'zod';
import { oc } from '@orpc/contract';
import {
  GameProviderSummarySchema,
  GameCategorySummaryWithTranslationsSchema,
  paginated,
  IdInputSchema,
  PageQuerySchema,
  UuidSchema,
} from '@openora/core/contracts';
import {
  ListGamesInputSchema,
  GameSchema,
  UpdateGameInputSchema,
  AdminGameSchema,
  ListAdminGamesInputSchema,
  SearchAdminGamesInputSchema,
  ReviewGameInputSchema,
  ReviewGamesInputSchema,
  ReviewGamesOutputSchema,
  CatalogStatsSchema,
  SetGamesActiveInputSchema,
  SetGamesActiveOutputSchema,
  AddGameTagsInputSchema,
  AddGameLinksOutputSchema,
  AddGameCategoriesInputSchema,
} from './catalog.js';
import {
  GameCategoryDetailSchema,
  CreateCategoryInputSchema,
  UpdateCategoryInputSchema,
  ListCategoryGamesInputSchema,
  CategoryGamesPageSchema,
  ReorderCategoryGamesInputSchema,
  ReorderCategoryGamesOutputSchema,
  UpdateCategoryPinsInputSchema,
  UpdateCategoryPinsOutputSchema,
  PreviewCategoryRuleInputSchema,
  CategoryRulePreviewSchema,
  EvaluateCategoryMembershipOutputSchema,
  GameCategoryRuleOptionSchema,
  GameSortOptionSchema,
} from './category.js';
import { GameFavoriteInputSchema, GameFavoriteAckSchema } from './favorite.js';
import {
  ListAdminProvidersInputSchema,
  GameProviderDetailSchema,
  CreateProviderInputSchema,
  UpdateProviderInputSchema,
} from './provider.js';
import {
  StartRoundInputSchema,
  StartRoundOutputSchema,
  EndRoundInputSchema,
  EndRoundOutputSchema,
  GameRoundSchema,
} from './round.js';
import { CatalogSlugSchema, CatalogFilterSchema } from './shared.js';
import {
  ListAdminTagsInputSchema,
  GameTagDetailSchema,
  CreateGameTagInputSchema,
  UpdateGameTagInputSchema,
} from './tag.js';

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

export const gamingContract = {
  listGames: oc
    .route({ method: 'GET', path: '/gaming/games' })
    .input(ListGamesInputSchema)
    .output(paginated(GameSchema)),

  getGame: oc
    .route({ method: 'GET', path: '/gaming/games/{id}' })
    .input(IdInputSchema)
    .output(GameSchema),

  getGameBySlug: oc
    .route({ method: 'GET', path: '/gaming/games/by-slug/{slug}' })
    .input(z.object({ slug: CatalogSlugSchema }))
    .output(GameSchema),

  startRound: oc
    .route({ method: 'POST', path: '/gaming/rounds/start' })
    .input(StartRoundInputSchema)
    .output(StartRoundOutputSchema),

  endRound: oc
    .route({ method: 'POST', path: '/gaming/rounds/{roundId}/end' })
    .input(EndRoundInputSchema)
    .output(EndRoundOutputSchema),

  listRounds: oc.route({ method: 'GET', path: '/gaming/rounds' }).output(z.array(GameRoundSchema)),

  listProviders: oc
    .route({ method: 'GET', path: '/gaming/providers' })
    .input(PageQuerySchema.extend({ categoryId: UuidSchema.optional() }))
    .output(paginated(GameProviderSummarySchema)),

  getProviderBySlug: oc
    .route({ method: 'GET', path: '/gaming/providers/{slug}' })
    .input(z.object({ slug: CatalogSlugSchema }))
    .output(GameProviderSummarySchema),

  listCategories: oc
    .route({ method: 'GET', path: '/gaming/categories' })
    .input(PageQuerySchema)
    .output(paginated(GameCategorySummaryWithTranslationsSchema)),

  getCategoryBySlug: oc
    .route({ method: 'GET', path: '/gaming/categories/{slug}' })
    .input(z.object({ slug: CatalogSlugSchema }))
    .output(GameCategorySummaryWithTranslationsSchema),

  listFavorites: oc.route({ method: 'GET', path: '/gaming/favorites' }).output(z.array(GameSchema)),

  listFavoriteIds: oc
    .route({ method: 'GET', path: '/gaming/favorites/ids' })
    .output(z.array(UuidSchema)),

  addFavorite: oc
    .route({ method: 'POST', path: '/gaming/favorites' })
    .input(GameFavoriteInputSchema)
    .output(GameFavoriteAckSchema),

  removeFavorite: oc
    .route({ method: 'DELETE', path: '/gaming/favorites/{gameId}' })
    .input(GameFavoriteInputSchema)
    .output(GameFavoriteAckSchema),
};

export const gamingAdminContract = {
  listAdminProviders: oc
    .route({ method: 'GET', path: '/backoffice/gaming/providers' })
    .input(ListAdminProvidersInputSchema)
    .output(paginated(GameProviderDetailSchema)),

  getAdminProvider: oc
    .route({ method: 'GET', path: '/backoffice/gaming/providers/{id}' })
    .input(IdInputSchema)
    .output(GameProviderDetailSchema),

  createProvider: oc
    .route({ method: 'POST', path: '/backoffice/gaming/providers' })
    .input(CreateProviderInputSchema)
    .output(GameProviderDetailSchema),

  updateProvider: oc
    .route({ method: 'PATCH', path: '/backoffice/gaming/providers/{id}' })
    .input(UpdateProviderInputSchema)
    .output(GameProviderDetailSchema),

  listAdminCategories: oc
    .route({ method: 'GET', path: '/backoffice/gaming/categories' })
    .input(CatalogFilterSchema)
    .output(paginated(GameCategoryDetailSchema)),

  getAdminCategory: oc
    .route({ method: 'GET', path: '/backoffice/gaming/categories/{id}' })
    .input(IdInputSchema)
    .output(GameCategoryDetailSchema),

  createCategory: oc
    .route({ method: 'POST', path: '/backoffice/gaming/categories' })
    .input(CreateCategoryInputSchema)
    .output(GameCategoryDetailSchema),

  updateCategory: oc
    .route({ method: 'PATCH', path: '/backoffice/gaming/categories/{id}' })
    .input(UpdateCategoryInputSchema)
    .output(GameCategoryDetailSchema),

  listAdminTags: oc
    .route({ method: 'GET', path: '/backoffice/gaming/tags' })
    .input(ListAdminTagsInputSchema)
    .output(paginated(GameTagDetailSchema)),

  getAdminTag: oc
    .route({ method: 'GET', path: '/backoffice/gaming/tags/{id}' })
    .input(IdInputSchema)
    .output(GameTagDetailSchema),

  createTag: oc
    .route({ method: 'POST', path: '/backoffice/gaming/tags' })
    .input(CreateGameTagInputSchema)
    .output(GameTagDetailSchema),

  updateTag: oc
    .route({ method: 'PATCH', path: '/backoffice/gaming/tags/{id}' })
    .input(UpdateGameTagInputSchema)
    .output(GameTagDetailSchema),

  deleteTag: oc
    .route({ method: 'DELETE', path: '/backoffice/gaming/tags/{id}' })
    .input(IdInputSchema)
    .output(z.boolean()),

  updateGame: oc
    .route({ method: 'PATCH', path: '/backoffice/gaming/games/{id}' })
    .input(UpdateGameInputSchema)
    .output(AdminGameSchema),

  listAdminGames: oc
    .route({ method: 'GET', path: '/backoffice/gaming/games' })
    .input(ListAdminGamesInputSchema)
    .output(paginated(AdminGameSchema)),

  searchAdminGames: oc
    .route({ method: 'POST', path: '/backoffice/gaming/games/search' })
    .input(SearchAdminGamesInputSchema)
    .output(paginated(AdminGameSchema)),

  reviewGame: oc
    .route({ method: 'POST', path: '/backoffice/gaming/games/{id}/review' })
    .input(ReviewGameInputSchema)
    .output(AdminGameSchema),

  reviewGames: oc
    .route({ method: 'POST', path: '/backoffice/gaming/games/bulk/review' })
    .input(ReviewGamesInputSchema)
    .output(ReviewGamesOutputSchema),

  getCatalogStats: oc
    .route({ method: 'GET', path: '/backoffice/gaming/stats' })
    .output(CatalogStatsSchema),

  setGamesActive: oc
    .route({ method: 'POST', path: '/backoffice/gaming/games/bulk/active' })
    .input(SetGamesActiveInputSchema)
    .output(SetGamesActiveOutputSchema),

  addGameTags: oc
    .route({ method: 'POST', path: '/backoffice/gaming/games/bulk/tags' })
    .input(AddGameTagsInputSchema)
    .output(AddGameLinksOutputSchema),

  addGameCategories: oc
    .route({ method: 'POST', path: '/backoffice/gaming/games/bulk/categories' })
    .input(AddGameCategoriesInputSchema)
    .output(AddGameLinksOutputSchema),

  listCategoryGames: oc
    .route({ method: 'GET', path: '/backoffice/gaming/categories/{id}/games' })
    .input(ListCategoryGamesInputSchema)
    .output(CategoryGamesPageSchema),

  reorderCategoryGames: oc
    .route({ method: 'PUT', path: '/backoffice/gaming/categories/{id}/games/order' })
    .input(ReorderCategoryGamesInputSchema)
    .output(ReorderCategoryGamesOutputSchema),

  updateCategoryPins: oc
    .route({ method: 'PUT', path: '/backoffice/gaming/categories/{id}/games/pins' })
    .input(UpdateCategoryPinsInputSchema)
    .output(UpdateCategoryPinsOutputSchema),

  previewCategoryRule: oc
    .route({ method: 'POST', path: '/backoffice/gaming/categories/rule-preview' })
    .input(PreviewCategoryRuleInputSchema)
    .output(CategoryRulePreviewSchema),

  evaluateCategoryMembership: oc
    .route({ method: 'POST', path: '/backoffice/gaming/categories/{id}/membership/evaluate' })
    .input(IdInputSchema)
    .output(EvaluateCategoryMembershipOutputSchema),

  getCategoryRuleOptions: oc
    .route({ method: 'GET', path: '/backoffice/gaming/category-rule-options' })
    .output(z.array(GameCategoryRuleOptionSchema)),

  getSortOptions: oc
    .route({ method: 'GET', path: '/backoffice/gaming/sort-options' })
    .output(z.array(GameSortOptionSchema)),
};

export * from './agent-tools.js';
export * from './round.js';
export * from './catalog.js';
export {
  CatalogSlugSchema,
  LEDGER_GAME_RECONCILE_QUEUE,
  LedgerGameReconcileJobSchema,
  LEDGER_GAME_RECONCILE_INTERVAL_MS,
  SYSTEM_ACTOR_ID,
  GAMES_CREATED_EVENT_BATCH,
  GAMES_CHANGED_EVENT_BATCH,
} from './shared.js';
export * from './favorite.js';
export * from './provider.js';
export * from './category.js';
export * from './tag.js';
