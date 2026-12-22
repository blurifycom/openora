import * as z from 'zod';
import {
  GameCategorySummaryWithTranslationsSchema,
  GameSortKeySchema,
  GameSortDirectionSchema,
  GameSortParamsSchema,
  TimestampSchema,
  GameCategoryMembershipModeSchema,
  GameCategoryRuleSchema,
  GameCategoryNameSchema,
  GameCategoryTranslationsSchema,
  UuidSchema,
  PageQuerySchema,
  paginated,
  GameCategoryRuleKeySchema,
  JsonSchemaDocumentSchema,
  queue,
  MINUTE_MS,
  HOUR_MS,
  GameCategoryMembershipTriggerSchema,
  IdInputSchema,
} from '@openora/core/contracts';
import { GameSchema } from './catalog.js';
import { CatalogSlugSchema, CatalogFilterSchema } from './shared.js';
import { oc } from '@orpc/contract';

export const GameCategoryDetailSchema = GameCategorySummaryWithTranslationsSchema.extend({
  isActive: z.boolean(),
  sortKey: GameSortKeySchema,
  sortDirection: GameSortDirectionSchema.nullable(),
  sortParams: GameSortParamsSchema,
  rankedAt: TimestampSchema.nullable(),
  membershipMode: GameCategoryMembershipModeSchema,
  membershipRule: GameCategoryRuleSchema.nullable(),
  membershipEvaluatedAt: TimestampSchema.nullable(),
  membershipAttemptedAt: TimestampSchema.nullable(),
  membershipLastError: z.string().nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type GameCategoryDetail = z.infer<typeof GameCategoryDetailSchema>;

/** @alias */
export const GameCategorySchema = GameCategoryDetailSchema;

export const CreateCategoryInputSchema = z.object({
  slug: CatalogSlugSchema,
  name: GameCategoryNameSchema,
  translations: GameCategoryTranslationsSchema.optional(),
  icon: z.string().trim().min(1).max(512).nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
  membershipMode: GameCategoryMembershipModeSchema.optional(),
  membershipRule: GameCategoryRuleSchema.optional(),
});

export type CreateCategoryInput = z.infer<typeof CreateCategoryInputSchema>;

export const UpdateCategoryInputSchema = z.object({
  id: UuidSchema,
  slug: CatalogSlugSchema.optional(),
  name: GameCategoryNameSchema.optional(),
  translations: GameCategoryTranslationsSchema.optional(),
  icon: z.string().trim().min(1).max(512).nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
  sortKey: GameSortKeySchema.optional(),
  sortDirection: GameSortDirectionSchema.nullable().optional(),
  sortParams: GameSortParamsSchema.optional(),
  membershipMode: GameCategoryMembershipModeSchema.optional(),
  membershipRule: GameCategoryRuleSchema.optional(),
});

export type UpdateCategoryInput = z.infer<typeof UpdateCategoryInputSchema>;

export const GAME_CATEGORY_GAMES_ORDER_MAX = 2000;

export const CategoryGameItemSchema = GameSchema.pick({
  id: true,
  name: true,
  slug: true,
  provider: true,
  thumbnailUrl: true,
  customThumbnailUrl: true,
  isActive: true,
}).extend({
  position: z.number().int().nullable(),
  pinnedPosition: z.number().int().nullable(),
  isPlayable: z.boolean(),
});

export const ListCategoryGamesInputSchema = PageQuerySchema.extend({
  id: UuidSchema,
});

export type ListCategoryGamesInput = z.infer<typeof ListCategoryGamesInputSchema>;

export const CategoryGamesPageSchema = paginated(CategoryGameItemSchema);

export type CategoryGamesPage = z.infer<typeof CategoryGamesPageSchema>;

export const ReorderCategoryGamesInputSchema = z.object({
  id: UuidSchema,
  gameIds: z
    .array(UuidSchema)
    .min(1)
    .max(GAME_CATEGORY_GAMES_ORDER_MAX)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'gameIds must be unique' }),
});

export type ReorderCategoryGamesInput = z.infer<typeof ReorderCategoryGamesInputSchema>;

export const ReorderCategoryGamesOutputSchema = z.object({
  sortKey: GameSortKeySchema,
  sortDirection: GameSortDirectionSchema.nullable(),
  sortParams: GameSortParamsSchema,
});

export const GAME_CATEGORY_PINS_MAX = 100;

const CategoryPinItemSchema = z.object({
  gameId: UuidSchema,
  position: z.number().int().min(0).max(GAME_CATEGORY_GAMES_ORDER_MAX),
});

export const UpdateCategoryPinsInputSchema = z.object({
  id: UuidSchema,
  pins: z
    .array(CategoryPinItemSchema)
    .max(GAME_CATEGORY_PINS_MAX)
    .superRefine((pins, ctx) => {
      const seenGameIds = new Set<string>();
      const seenPositions = new Set<number>();
      for (const [index, pin] of pins.entries()) {
        if (seenGameIds.has(pin.gameId)) {
          ctx.addIssue({
            code: 'custom',
            message: 'gameId must be unique',
            path: [index, 'gameId'],
          });
        }
        seenGameIds.add(pin.gameId);
        if (seenPositions.has(pin.position)) {
          ctx.addIssue({
            code: 'custom',
            message: 'position must be unique',
            path: [index, 'position'],
          });
        }
        seenPositions.add(pin.position);
      }
    }),
});

export type UpdateCategoryPinsInput = z.infer<typeof UpdateCategoryPinsInputSchema>;

export const UpdateCategoryPinsOutputSchema = z.object({
  pins: z.array(z.object({ gameId: UuidSchema, position: z.number().int().nonnegative() })),
});

export const GameCategoryRuleOptionSchema = z.object({
  key: GameCategoryRuleKeySchema,
  exposesReporting: z.boolean(),
  paramsJsonSchema: JsonSchemaDocumentSchema,
});

export type GameCategoryRuleOption = z.infer<typeof GameCategoryRuleOptionSchema>;

export const GameSortOptionSchema = z.object({
  key: GameSortKeySchema,
  directions: z.array(GameSortDirectionSchema).min(1),
  paramsJsonSchema: JsonSchemaDocumentSchema,
});

export type GameSortOption = z.infer<typeof GameSortOptionSchema>;

export const GAME_CATEGORY_RANK_QUEUE = queue('gaming.category.rank');

export const GameCategoryRankJobSchema = z.object({
  categoryId: UuidSchema,
});

export type GameCategoryRankJob = z.infer<typeof GameCategoryRankJobSchema>;

export const GAME_CATEGORY_RANK_SWEEP_QUEUE = queue('gaming.category.rank-sweep');

export const GameCategoryRankSweepJobSchema = z.object({});

export const RANK_SWEEP_INTERVAL_MS = MINUTE_MS;

export const RANK_SWEEP_BATCH_LIMIT = 200;

export const RANK_RETRY_BASE_MS = 120_000;

export const RANK_RETRY_MAX_MS = HOUR_MS;

export const PreviewCategoryRuleInputSchema = PageQuerySchema.extend({
  rule: GameCategoryRuleSchema,
});

export type PreviewCategoryRuleInput = z.infer<typeof PreviewCategoryRuleInputSchema>;

export const CategoryRulePreviewItemSchema = GameSchema.pick({
  id: true,
  name: true,
  slug: true,
  provider: true,
  thumbnailUrl: true,
  customThumbnailUrl: true,
  isActive: true,
});

export const CategoryRulePreviewSchema = paginated(CategoryRulePreviewItemSchema);

export type CategoryRulePreview = z.infer<typeof CategoryRulePreviewSchema>;

export const EvaluateCategoryMembershipOutputSchema = z.object({
  matchedCount: z.number().int().nonnegative(),
  addedCount: z.number().int().nonnegative(),
  removedCount: z.number().int().nonnegative(),
  evaluatedAt: TimestampSchema,
});

export type EvaluateCategoryMembershipOutput = z.infer<
  typeof EvaluateCategoryMembershipOutputSchema
>;

export const GAME_CATEGORY_RULE_MATCH_MAX = 5000;

export const MEMBERSHIP_SWEEP_BATCH_LIMIT = 200;

export const MEMBERSHIP_EVENT_DEBOUNCE_MS = 250;

export const GAME_CATEGORY_MEMBERSHIP_QUEUE = queue('gaming.category.membership');

export const GameCategoryMembershipJobSchema = z.object({
  categoryId: UuidSchema,
  trigger: GameCategoryMembershipTriggerSchema.exclude(['admin']),
});

export type GameCategoryMembershipJob = z.infer<typeof GameCategoryMembershipJobSchema>;

export const GAME_CATEGORY_MEMBERSHIP_SWEEP_QUEUE = queue('gaming.category.membership-sweep');

export const GameCategoryMembershipSweepJobSchema = z.object({});

export const MEMBERSHIP_SWEEP_CRON = '15 * * * *';

export const categoryContract = {
  listCategories: oc
    .route({ method: 'GET', path: '/gaming/categories' })
    .input(PageQuerySchema)
    .output(paginated(GameCategorySummaryWithTranslationsSchema)),

  getCategoryBySlug: oc
    .route({ method: 'GET', path: '/gaming/categories/{slug}' })
    .input(z.object({ slug: CatalogSlugSchema }))
    .output(GameCategorySummaryWithTranslationsSchema),
};

export const categoryAdminContract = {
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
