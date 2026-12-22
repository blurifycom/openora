import * as z from 'zod';
import {
  UuidSchema,
  GameProviderSummarySchema,
  GameCategorySummaryWithTranslationsSchema,
  GameTagSummarySchema,
  GameTypeSchema,
  GameReviewStatusSchema,
  TimestampSchema,
  QueryBooleanSchema,
  queryArraySchema,
  GAME_TYPES,
  GAME_REVIEW_STATUSES,
  CountryCodeSchema,
  GameCategoryRuleClauseSchema,
  GameBulkTargetFieldsSchema,
  hasGameBulkTarget,
  gameBulkTargetRefinement,
  GameBulkIdsSchema,
  IdInputSchema,
  GameReviewDecisionSchema,
  paginated,
} from '@openora/core/contracts';
import { CatalogQueryBaseSchema, CatalogSlugSchema, CustomImageUrlSchema } from './shared.js';
import { oc } from '@orpc/contract';

export const GameSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  slug: z.string(),
  provider: GameProviderSummarySchema,
  aggregator: z.string(),
  categories: z.array(GameCategorySummaryWithTranslationsSchema),
  tags: z.array(GameTagSummarySchema),
  gameType: GameTypeSchema,
  thumbnailUrl: z.string().nullable(),
  customThumbnailUrl: z.string().nullable(),
  isActive: z.boolean(),
  isUnavailable: z.boolean(),
  metadata: z.unknown().nullable(),
});

export const AdminGameSchema = GameSchema.extend({
  reviewStatus: GameReviewStatusSchema,
  reviewedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
});

export type AdminGame = z.infer<typeof AdminGameSchema>;

export const ListGamesInputSchema = CatalogQueryBaseSchema.extend({
  providerId: UuidSchema.optional(),
  categoryId: UuidSchema.optional(),
});

export type ListGamesInput = z.infer<typeof ListGamesInputSchema>;

export const ListAdminGamesInputSchema = ListGamesInputSchema.extend({
  isActive: QueryBooleanSchema.optional(),
  isUnavailable: QueryBooleanSchema.optional(),
  categoryIds: queryArraySchema(UuidSchema, 50).optional(),
  uncategorized: QueryBooleanSchema.optional(),
  tagIds: queryArraySchema(UuidSchema, 50).optional(),
  gameTypes: queryArraySchema(GameTypeSchema, GAME_TYPES.length).optional(),
  reviewStatuses: queryArraySchema(GameReviewStatusSchema, GAME_REVIEW_STATUSES.length).optional(),
  geoBlocked: QueryBooleanSchema.optional(),
  geoBlockedCountries: queryArraySchema(CountryCodeSchema, 50).optional(),
  geoAvailableCountries: queryArraySchema(CountryCodeSchema, 50).optional(),
})
  .refine(
    (input) => !(input.uncategorized === true && (input.categoryId || input.categoryIds?.length)),
    { message: 'uncategorized cannot be combined with a category filter', path: ['uncategorized'] },
  )
  .refine((input) => !(input.geoBlocked === false && input.geoBlockedCountries?.length), {
    message: 'geoBlocked=false cannot be combined with geoBlockedCountries',
    path: ['geoBlocked'],
  })
  .refine((input) => !(input.geoBlocked === true && input.geoAvailableCountries?.length), {
    message: 'geoBlocked=true cannot be combined with geoAvailableCountries',
    path: ['geoAvailableCountries'],
  })
  .refine(
    (input) =>
      !input.geoBlockedCountries?.length ||
      !input.geoAvailableCountries?.length ||
      !input.geoBlockedCountries.some((code) => input.geoAvailableCountries?.includes(code)),
    {
      message: 'geoAvailableCountries cannot share a country with geoBlockedCountries',
      path: ['geoAvailableCountries'],
    },
  );

export type ListAdminGamesInput = z.infer<typeof ListAdminGamesInputSchema>;

export const ADMIN_GAME_RULE_CLAUSES_MAX = 5;

export const ADMIN_GAME_RULE_MATCH_MAX = 20_000;

export const SearchAdminGamesInputSchema = ListAdminGamesInputSchema.safeExtend({
  rules: z.array(GameCategoryRuleClauseSchema).max(ADMIN_GAME_RULE_CLAUSES_MAX).optional(),
});

export type SearchAdminGamesInput = z.infer<typeof SearchAdminGamesInputSchema>;

export type GameSearchRuleTooBroadData = {
  reason: 'rule_filter_too_broad';
  matchedCount: number;
  max: number;
};

const CatalogCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  inactive: z.number().int().nonnegative(),
});

export const CatalogStatsSchema = z.object({
  providers: CatalogCountsSchema.extend({
    autoApprove: z.number().int().nonnegative(),
  }),
  categories: CatalogCountsSchema,
  games: CatalogCountsSchema.extend({
    unavailable: z.number().int().nonnegative(),
    playable: z.number().int().nonnegative(),
    pendingReview: z.number().int().nonnegative(),
  }),
});

export type CatalogStats = z.infer<typeof CatalogStatsSchema>;

export const UpdateGameInputSchema = z.object({
  id: UuidSchema,
  name: z.string().trim().min(1).max(256).optional(),
  slug: CatalogSlugSchema.optional(),
  providerId: UuidSchema.optional(),
  aggregator: z.string().trim().min(1).max(64).optional(),
  thumbnailUrl: z.string().trim().min(1).max(512).nullable().optional(),
  customThumbnailUrl: CustomImageUrlSchema.nullable().optional(),
  isActive: z.boolean().optional(),
  metadata: z.unknown().nullable().optional(),
  categoryIds: z.array(UuidSchema).max(50).optional(),
  tagIds: z.array(UuidSchema).max(50).optional(),
});

export type UpdateGameInput = z.infer<typeof UpdateGameInputSchema>;

export const SetGamesActiveInputSchema = GameBulkTargetFieldsSchema.extend({
  isActive: z.boolean(),
}).refine(hasGameBulkTarget, gameBulkTargetRefinement);

export type SetGamesActiveInput = z.infer<typeof SetGamesActiveInputSchema>;

export const AddGameTagsInputSchema = GameBulkTargetFieldsSchema.extend({
  tagIds: z.array(UuidSchema).min(1).max(50),
}).refine(hasGameBulkTarget, gameBulkTargetRefinement);

export type AddGameTagsInput = z.infer<typeof AddGameTagsInputSchema>;

export const AddGameCategoriesInputSchema = GameBulkTargetFieldsSchema.extend({
  categoryIds: z.array(UuidSchema).min(1).max(50),
}).refine(hasGameBulkTarget, gameBulkTargetRefinement);

export type AddGameCategoriesInput = z.infer<typeof AddGameCategoriesInputSchema>;

const BulkCountSchema = z.object({
  updatedCount: z.number().int().nonnegative(),
  unchangedCount: z.number().int().nonnegative(),
});

export const AddGameLinksOutputSchema = z.object({
  games: BulkCountSchema,
  notFound: GameBulkIdsSchema,
});

export type AddGameLinksOutput = z.infer<typeof AddGameLinksOutputSchema>;

export const SetGamesActiveOutputSchema = z.object({
  games: BulkCountSchema,
  providers: BulkCountSchema,
  notFound: GameBulkIdsSchema,
  unplayableGameIds: z.array(UuidSchema),
  reviewSkippedCount: z.number().int().nonnegative(),
});

export type SetGamesActiveOutput = z.infer<typeof SetGamesActiveOutputSchema>;

export const ReviewGameInputSchema = IdInputSchema.extend({
  decision: GameReviewDecisionSchema,
});

export type ReviewGameInput = z.infer<typeof ReviewGameInputSchema>;

export const ReviewGamesInputSchema = GameBulkTargetFieldsSchema.extend({
  decision: GameReviewDecisionSchema,
}).refine(hasGameBulkTarget, gameBulkTargetRefinement);

export type ReviewGamesInput = z.infer<typeof ReviewGamesInputSchema>;

export const ReviewGamesOutputSchema = z.object({
  games: BulkCountSchema,
  notFound: GameBulkIdsSchema,
  unplayableGameIds: z.array(UuidSchema),
});

export type ReviewGamesOutput = z.infer<typeof ReviewGamesOutputSchema>;

export const catalogContract = {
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
};

export const catalogAdminContract = {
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
};
