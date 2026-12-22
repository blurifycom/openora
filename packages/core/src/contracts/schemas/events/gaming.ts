import * as z from 'zod';
import { isWagerRtp, WagerProductSchema } from '../../adapters/wager-context.js';
import { CurrencyTickerSchema, UuidSchema } from '../common.js';
import {
  GameAddedCategoryLinksSchema,
  GameAddedTagLinksSchema,
  GameCategoryMembershipModeSchema,
  GameCategoryMembershipTriggerSchema,
  GameCategoryRuleSchema,
  GameCategoryTranslationsSchema,
  GameProviderAggregatorMappingSchema,
  GameReviewDecisionSchema,
  GameReviewStatusSchema,
  GameSortDirectionSchema,
  GameSortKeySchema,
  GameSortParamsSchema,
  GameTagSnapshotSchema,
  GAME_TYPES,
} from '../game.js';
import {
  DEFAULT_LOBBY_LAYOUT_KEY,
  LobbyLayoutKeySchema,
  LobbyLayoutSnapshotSchema,
} from '../lobby.js';
import { authContextBase, gameBulkEventBase } from './shared.js';

const lobbyLayoutAuditSnapshotSchema = LobbyLayoutSnapshotSchema;

const gameProviderSnapshotSchema = z.object({
  slug: z.string(),
  name: z.string(),
  aggregatorMappings: z.array(GameProviderAggregatorMappingSchema),
  logoUrl: z.string().nullable(),
  customLogoUrl: z.string().nullable().default(null),
  metadata: z.unknown().nullable(),
  isActive: z.boolean(),
  autoApproveNewGames: z.boolean().default(false),
});

const gameCategorySnapshotSchema = z.object({
  slug: z.string(),
  name: z.string(),
  translations: GameCategoryTranslationsSchema.optional(),
  icon: z.string().nullable(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  sortKey: GameSortKeySchema.default('manual'),
  sortDirection: GameSortDirectionSchema.nullable().default(null),
  sortParams: GameSortParamsSchema.default({}),
  rankedAt: z.string().nullable().default(null),
  membershipMode: GameCategoryMembershipModeSchema.default('manual'),
  membershipRule: GameCategoryRuleSchema.nullable().default(null),
});

export const gamingRoundEvents = {
  'gaming.round.started': z.object({
    roundId: UuidSchema,
    gameId: UuidSchema,
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    currency: CurrencyTickerSchema,
  }),
  'gaming.round.ended': z.object({
    roundId: UuidSchema,
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
} as const;

export const gamingCatalogEvents = {
  'lobby.layout.updated': authContextBase.extend({
    actorId: UuidSchema.optional(),
    layoutKey: LobbyLayoutKeySchema.default(DEFAULT_LOBBY_LAYOUT_KEY),
    before: lobbyLayoutAuditSnapshotSchema,
    after: lobbyLayoutAuditSnapshotSchema,
  }),
  'gaming.provider.created': authContextBase.extend(gameProviderSnapshotSchema.shape).extend({
    providerId: UuidSchema,
    actorId: UuidSchema,
  }),
  'gaming.provider.updated': authContextBase.extend({
    providerId: UuidSchema,
    actorId: UuidSchema,
    bulkOperationId: UuidSchema.optional(),
    before: gameProviderSnapshotSchema,
    after: gameProviderSnapshotSchema,
  }),
  'gaming.category.created': authContextBase.extend(gameCategorySnapshotSchema.shape).extend({
    categoryId: UuidSchema,
    actorId: UuidSchema,
  }),
  'gaming.category.updated': authContextBase.extend({
    categoryId: UuidSchema,
    actorId: UuidSchema,
    before: gameCategorySnapshotSchema,
    after: gameCategorySnapshotSchema,
  }),
  'gaming.category.games_reordered': authContextBase.extend({
    categoryId: UuidSchema,
    actorId: UuidSchema,
    before: z.array(UuidSchema),
    after: z.array(UuidSchema),
    sortKeyBefore: GameSortKeySchema.default('manual'),
    sortKeyAfter: GameSortKeySchema.default('manual'),
    sortDirectionBefore: GameSortDirectionSchema.nullable().default(null),
    sortDirectionAfter: GameSortDirectionSchema.nullable().default(null),
    sortParamsBefore: GameSortParamsSchema.default({}),
    sortParamsAfter: GameSortParamsSchema.default({}),
  }),
  'gaming.category.pins_updated': authContextBase.extend({
    categoryId: UuidSchema,
    actorId: UuidSchema,
    before: z.array(z.object({ gameId: UuidSchema, position: z.number().int().nonnegative() })),
    after: z.array(z.object({ gameId: UuidSchema, position: z.number().int().nonnegative() })),
  }),
  'gaming.category.membership_evaluated': authContextBase.extend({
    categoryId: UuidSchema,
    actorId: UuidSchema,
    trigger: GameCategoryMembershipTriggerSchema,
    matchedCount: z.number().int().nonnegative(),
    relabeledCount: z.number().int().nonnegative().default(0),
    addedGameIds: z.array(UuidSchema),
    removedGameIds: z.array(UuidSchema),
  }),
  'gaming.category.membership_evaluation.failed': authContextBase.extend({
    categoryId: UuidSchema,
    actorId: UuidSchema,
    reason: z.string().max(500),
  }),
  'gaming.games.created': z.object({
    gameIds: z.array(UuidSchema).min(1).max(1000),
  }),
  'gaming.games.changed': z.object({
    gameIds: z.array(UuidSchema).max(1000),
    tagIds: z.array(UuidSchema).max(1000),
    providerIds: z.array(UuidSchema).max(1000),
  }),
  'gaming.ledger_game.projected': z.object({
    games: z
      .array(
        z.object({
          gameId: UuidSchema,
          providerId: UuidSchema,
          gameType: z.enum(GAME_TYPES),
          wagerProduct: WagerProductSchema.nullable().optional(),
          rtp: z.string().refine(isWagerRtp, 'decimal fraction in [0, 1]').nullable().optional(),
          version: z.number().int().nonnegative(),
        }),
      )
      .min(1)
      .max(1000),
  }),
  'gaming.tag.created': authContextBase
    .extend({ tagId: UuidSchema })
    .extend(GameTagSnapshotSchema.shape)
    .extend({ actorId: UuidSchema }),
  'gaming.tag.updated': authContextBase.extend({
    tagId: UuidSchema,
    actorId: UuidSchema,
    before: GameTagSnapshotSchema,
    after: GameTagSnapshotSchema,
  }),
  'gaming.tag.deleted': authContextBase.extend({
    tagId: UuidSchema,
    actorId: UuidSchema,
    before: GameTagSnapshotSchema,
    after: z.object({
      deleted: z.literal(true),
      affectedGameIds: z.array(UuidSchema),
    }),
  }),
  'gaming.game.updated': authContextBase.extend({
    gameId: UuidSchema,
    actorId: UuidSchema,
    before: z.object({
      slug: z.string(),
      name: z.string(),
      providerId: UuidSchema,
      aggregator: z.string(),
      thumbnailUrl: z.string().nullable(),
      customThumbnailUrl: z.string().nullable().default(null),
      isActive: z.boolean(),
      categoryIds: z.array(UuidSchema),
      tagIds: z.array(UuidSchema).default([]),
      metadata: z.unknown().nullable(),
    }),
    after: z.object({
      slug: z.string(),
      name: z.string(),
      providerId: UuidSchema,
      aggregator: z.string(),
      thumbnailUrl: z.string().nullable(),
      customThumbnailUrl: z.string().nullable().default(null),
      isActive: z.boolean(),
      categoryIds: z.array(UuidSchema),
      tagIds: z.array(UuidSchema).default([]),
      metadata: z.unknown().nullable(),
    }),
  }),
  'gaming.games.bulk_updated': z.discriminatedUnion('operation', [
    gameBulkEventBase.extend({
      operation: z.literal('set_active'),
      bulkOperationId: UuidSchema,
      isActive: z.boolean(),
      changedGameIds: z.array(UuidSchema),
      changedProviderIds: z.array(UuidSchema),
      affectedCategoryIds: z.array(UuidSchema).optional(),
    }),
    gameBulkEventBase.extend({
      operation: z.literal('add_tags'),
      tagIds: z.array(UuidSchema),
      addedLinks: GameAddedTagLinksSchema,
    }),
    gameBulkEventBase.extend({
      operation: z.literal('add_categories'),
      categoryIds: z.array(UuidSchema),
      addedLinks: GameAddedCategoryLinksSchema,
    }),
  ]),
  'gaming.games.reviewed': authContextBase.extend({
    actorId: UuidSchema,
    decision: GameReviewDecisionSchema,
    previousStatus: GameReviewStatusSchema.extract(['pending', 'declined']),
    gameIds: z.array(UuidSchema).min(1),
    bulkOperationId: UuidSchema.optional(),
  }),
  'gaming.games.auto_approved': z.object({
    providerId: UuidSchema,
    gameIds: z.array(UuidSchema).min(1).max(1000),
  }),
  'gaming.game.availability_changed': z.object({
    gameId: UuidSchema,
    before: z.object({ isUnavailable: z.boolean() }),
    after: z.object({ isUnavailable: z.boolean() }),
  }),
} as const;
