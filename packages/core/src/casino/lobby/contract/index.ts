import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  DEFAULT_LOBBY_LAYOUT_KEY,
  LobbyLayoutKeySchema,
  type LobbyLayoutKey,
  LobbyLayoutSectionSnapshotSchema,
  LobbyLayoutSnapshotSchema,
  LobbySectionConfigSchema,
  LobbySectionDataSchema,
  LobbySectionTypeSchema,
  TimestampSchema,
  GameCategorySummaryWithTranslationsSchema,
  GameTagSummarySchema,
  GameProviderSummarySchema,
  UuidSchema,
  PageQuerySchema,
} from '@openora/core/contracts';

export const LOBBY_SECTION_COUNT_MAX = 20;
const LOBBY_CATEGORY_GAMES_MAX = 500;

export const GameSummarySchema = z.object({
  id: UuidSchema,
  name: z.string(),
  slug: z.string(),
  provider: GameProviderSummarySchema,
  categories: z.array(GameCategorySummaryWithTranslationsSchema),
  tags: z.array(GameTagSummarySchema),
  thumbnailUrl: z.string().nullable(),
  customThumbnailUrl: z.string().nullable(),
});

export const LobbyCategorySchema = z.object({
  id: UuidSchema,
  name: z.string(),
  slug: z.string(),
  sortOrder: z.number(),
  gameCount: z.number(),
});

export const LobbyCategoryDetailSchema = z.object({
  id: UuidSchema,
  name: z.string(),
  slug: z.string(),
  games: z.array(GameSummarySchema),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
});

export const LobbyCategoryInputSchema = z.object({
  slug: z.string(),
  page: PageQuerySchema.shape.page,
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(LOBBY_CATEGORY_GAMES_MAX)
    .default(LOBBY_CATEGORY_GAMES_MAX),
});
export type LobbyCategoryInput = z.infer<typeof LobbyCategoryInputSchema>;

export const FeaturedSlotSchema = z.object({
  id: UuidSchema,
  title: z.string(),
  gameId: UuidSchema,
  gameName: z.string(),
  thumbnailUrl: z.string().nullable(),
  customThumbnailUrl: z.string().nullable(),
  placement: z.string(),
  sortOrder: z.number(),
});

export const LobbyAdminSectionSchema = LobbyLayoutSectionSnapshotSchema.extend({
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type LobbyAdminSection = z.infer<typeof LobbyAdminSectionSchema>;

export const LobbyAdminLayoutSchema = LobbyLayoutSnapshotSchema.extend({
  sections: z.array(LobbyAdminSectionSchema).max(LOBBY_SECTION_COUNT_MAX),
});
export type LobbyAdminLayout = z.infer<typeof LobbyAdminLayoutSchema>;

export const LobbySectionSaveInputSchema = z
  .object({
    id: UuidSchema.optional(),
    type: LobbySectionTypeSchema,
    config: LobbySectionConfigSchema,
    isEnabled: z.boolean().default(true),
  })
  .strict();
export type LobbySectionSaveInput = z.infer<typeof LobbySectionSaveInputSchema>;

const LayoutKeyInputSchema = LobbyLayoutKeySchema.default(DEFAULT_LOBBY_LAYOUT_KEY);

export const LobbyLayoutKeyInputSchema = z.object({ layoutKey: LayoutKeyInputSchema }).prefault({});
export type LobbyLayoutKeyInput = z.infer<typeof LobbyLayoutKeyInputSchema>;

export const ReplaceLobbyLayoutInputSchema = z
  .object({
    layoutKey: LayoutKeyInputSchema,
    version: z.number().int().min(0),
    sections: z.array(LobbySectionSaveInputSchema).max(LOBBY_SECTION_COUNT_MAX),
  })
  .describe('Complete replacement of one lobby layout; its omitted existing sections are deleted.');
export type ReplaceLobbyLayoutInput = Omit<
  z.infer<typeof ReplaceLobbyLayoutInputSchema>,
  'layoutKey'
> & { layoutKey?: LobbyLayoutKey };

export const LobbyResolvedSectionSchema = z.object({
  id: UuidSchema,
  type: LobbySectionTypeSchema,
  data: LobbySectionDataSchema,
});
export type LobbyResolvedSection = z.infer<typeof LobbyResolvedSectionSchema>;

export const lobbyContract = {
  listCategories: oc
    .route({ method: 'GET', path: '/lobby/categories' })
    .output(z.array(LobbyCategorySchema)),

  getCategoryBySlug: oc
    .route({ method: 'GET', path: '/lobby/categories/{slug}' })
    .input(LobbyCategoryInputSchema)
    .output(LobbyCategoryDetailSchema),

  getFeatured: oc
    .route({ method: 'GET', path: '/lobby/featured' })
    .output(z.array(FeaturedSlotSchema)),

  search: oc
    .route({ method: 'GET', path: '/lobby/search' })
    .input(z.object({ q: z.string() }))
    .output(z.array(GameSummarySchema)),

  getLayout: oc
    .route({ method: 'GET', path: '/lobby/layout' })
    .input(LobbyLayoutKeyInputSchema)
    .output(z.array(LobbyResolvedSectionSchema)),

  getAdminLayout: oc
    .route({ method: 'GET', path: '/backoffice/lobby/layout' })
    .input(LobbyLayoutKeyInputSchema)
    .output(LobbyAdminLayoutSchema),

  replaceLayout: oc
    .route({ method: 'PUT', path: '/backoffice/lobby/layout' })
    .input(ReplaceLobbyLayoutInputSchema)
    .output(LobbyAdminLayoutSchema),
};
