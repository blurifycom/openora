import { implement } from '@orpc/server';
import { getUserId, mapErrors, type AdminGuard, type OssContext } from '@openora/core/server';
import {
  GameSortConfigInvalidError,
  GameCategorySlugTakenError,
  GameCategoryRuleRequiredError,
  GameCategoryUpdateContendedError,
  CategoryGameNotMemberError,
  GameCategoryMembershipContendedError,
  GameCategoryNotRuleManagedError,
  GameCategoryRuleInvalidError,
  GameCategoryRuleTooBroadError,
  GameCategoryRuleUnavailableError,
  GameSearchRuleTooBroadError,
} from '../service/category/category.errors.js';
import { listSortOptions } from '../service/category/resolve-sort-patch.js';
import {
  type GameSortDeps,
  type GameCategoryRuleDeps,
} from '../service/shared/game-category-rule-deps.js';
import {
  gamingContract,
  gamingAdminContract,
  type ListAdminGamesInput,
} from '../contract/index.js';
import {
  GameNotFoundError,
  GameCategoryNotFoundError,
  GameCategoryRuleManagedError,
  GameTagNotFoundError,
} from '../service/shared/shared.errors.js';
import {
  GameRoundNotFoundError,
  RgRestrictedError,
  InsufficientBalanceError,
  GameGeoRestrictedError,
} from '../service/round/round.errors.js';
import {
  GameSlugTakenError,
  GameAggregatorNotMappedError,
  GameThumbnailHostNotAllowedError,
  GameGeoFiltersUnavailableError,
  GameNotPendingReviewError,
} from '../service/catalog/catalog.errors.js';
import { listGamesPublic } from '../service/catalog/list-games.js';
import { getGame, getGameBySlug, getAdminGame } from '../service/catalog/get-game.js';
import { startRound } from '../service/round/start-round.js';
import { endRound } from '../service/round/end-round.js';
import { getUserRounds } from '../service/round/get-user-rounds.js';
import { updateGame } from '../service/catalog/update-game.js';
import { listGamesAdmin, getCatalogStats } from '../service/catalog/list-games-admin.js';
import {
  type GamingDeps,
  type GameCategoryDeps,
  type GameCategoryMembershipDeps,
  type GameTagDeps,
  type GameProviderDeps,
  type GameBulkDeps,
  type GameFavoriteDeps,
} from '../service/shared/deps.js';
import {
  listActiveGameCategories,
  getActiveGameCategoryBySlug,
  listGameCategoriesAdmin,
  getGameCategory,
  createGameCategory,
} from '../service/category/create-game-category.js';
import { updateGameCategory } from '../service/category/update-game-category.js';
import {
  listCategoryGames,
  reorderCategoryGames,
  updateCategoryPins,
} from '../service/category/reorder-category-games.js';
import { evaluateCategoryMembership } from '../service/category/evaluate-category-membership.js';
import {
  type GameCategoryRuleAuthorizer,
  ruleExposesReporting,
  previewCategoryRule,
  listCategoryRuleOptions,
  resolveSearchRuleGameIds,
} from '../service/category/resolve-rule-game-ids.js';
import { GameTagNameTakenError, GameTagSystemDeletionError } from '../service/tag/tag.errors.js';
import {
  listGameTagsAdmin,
  getGameTag,
  createGameTag,
  updateGameTag,
  deleteGameTag,
} from '../service/tag/create-game-tag.js';
import {
  GameProviderLogoHostNotAllowedError,
  GameProviderNotFoundError,
  GameProviderSlugTakenError,
  GameProviderVendorIdTakenError,
  GameProviderMappingInUseError,
} from '../service/provider/provider.errors.js';
import {
  listActiveGameProviders,
  getActiveGameProviderBySlug,
  listGameProvidersAdmin,
  getGameProvider,
} from '../service/provider/list-active-game-providers.js';
import {
  createGameProvider,
  updateGameProvider,
} from '../service/provider/create-game-provider.js';
import { setGamesActive } from '../service/catalog/set-games-active.js';
import { reviewGame, reviewGames } from '../service/catalog/review-games.js';
import { addGameTags, addGameCategories } from '../service/catalog/add-game-tags.js';
import {
  cachedCatalog,
  catalogCacheKeys,
  invalidateCatalog,
} from '../service/shared/cached-catalog.js';
import { GameFavoriteLimitReachedError } from '../service/favorite/favorite.errors.js';
import {
  listFavoriteGames,
  listFavoriteGameIds,
  addFavoriteGame,
  removeFavoriteGame,
} from '../service/favorite/add-favorite-game.js';
import {
  GameBulkTooManyGamesError,
  GamingUnknownGameError,
  MaxBetExceededError,
  RgLimitExceededError,
  LedgerProjectionStaleError,
  type CacheAdapter,
} from '@openora/core/contracts';

const CATALOG_MUTATIONS: ReadonlySet<string> = new Set(
  Object.entries(gamingAdminContract)
    .filter(([, procedure]) => procedure['~orpc'].route.method !== 'GET')
    .map(([name]) => name),
);

export function createGamingRouter({
  gaming,
  providers,
  categories,
  rules,
  membership,
  tags,
  bulk,
  favorites,
  adminGuard,
  sorts,
  cache,
}: {
  gaming: GamingDeps;
  providers: GameProviderDeps;
  categories: GameCategoryDeps;
  rules: GameCategoryRuleDeps;
  membership: GameCategoryMembershipDeps;
  tags: GameTagDeps;
  bulk: GameBulkDeps;
  favorites: GameFavoriteDeps;
  adminGuard: AdminGuard;
  sorts: GameSortDeps;
  cache?: CacheAdapter;
}) {
  const os = implement({ ...gamingContract, ...gamingAdminContract })
    .$context<OssContext>()
    .use(async ({ path, next }) => {
      const result = await next();
      if (CATALOG_MUTATIONS.has(path.slice(1).join('.'))) {
        await invalidateCatalog(cache);
      }
      return result;
    });

  const catalog = <T>(key: string, load: () => Promise<T>) => cachedCatalog(cache, key, load);

  function ruleReportingAccess(context: OssContext): GameCategoryRuleAuthorizer {
    return async (rule) => {
      if (ruleExposesReporting(rules, rule)) {
        await adminGuard.assert(context, 'report', 'view');
      }
    };
  }

  async function geoFilterAccess(context: OssContext, input: ListAdminGamesInput) {
    if (
      input.geoBlocked !== undefined ||
      input.geoBlockedCountries ||
      input.geoAvailableCountries
    ) {
      await adminGuard.assert(context, 'compliance', 'view');
    }
  }

  return os.router({
    listGames: os.listGames.handler(({ input }) =>
      input.q
        ? listGamesPublic(gaming, input)
        : catalog(catalogCacheKeys.games(input), () => listGamesPublic(gaming, input)),
    ),

    getGame: os.getGame.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameNotFoundError }, () =>
        catalog(catalogCacheKeys.game(input.id), () =>
          getGame(gaming, input.id, { activeOnly: true }),
        ),
      ),
    ),

    getGameBySlug: os.getGameBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameNotFoundError }, () =>
        catalog(catalogCacheKeys.gameBySlug(input.slug), () =>
          getGameBySlug(gaming, input.slug, { activeOnly: true }),
        ),
      ),
    ),

    startRound: os.startRound.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: [GameNotFoundError, GamingUnknownGameError],
          CONFLICT: [RgRestrictedError, RgLimitExceededError, GameGeoRestrictedError],
          BAD_REQUEST: [InsufficientBalanceError, MaxBetExceededError],
          SERVICE_UNAVAILABLE: LedgerProjectionStaleError,
        },
        () =>
          startRound(
            gaming,
            getUserId(context),
            input.gameId,
            input.currency,
            input.betAmount,
            context.clientMeta.ip,
          ),
      ),
    ),

    endRound: os.endRound.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: GameRoundNotFoundError }, () =>
        endRound(gaming, getUserId(context), input.roundId),
      ),
    ),

    listRounds: os.listRounds.handler(({ context }) => getUserRounds(gaming, getUserId(context))),

    listProviders: os.listProviders.handler(({ input }) =>
      catalog(catalogCacheKeys.providers(input), () => listActiveGameProviders(providers, input)),
    ),

    getProviderBySlug: os.getProviderBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameProviderNotFoundError }, () =>
        catalog(catalogCacheKeys.provider(input.slug), () =>
          getActiveGameProviderBySlug(providers, input.slug),
        ),
      ),
    ),

    listCategories: os.listCategories.handler(({ input }) =>
      catalog(catalogCacheKeys.categories(input), () =>
        listActiveGameCategories(categories, input),
      ),
    ),

    getCategoryBySlug: os.getCategoryBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        catalog(catalogCacheKeys.category(input.slug), () =>
          getActiveGameCategoryBySlug(categories, input.slug),
        ),
      ),
    ),

    listFavorites: os.listFavorites.handler(({ context }) =>
      listFavoriteGames(favorites, getUserId(context)),
    ),

    listFavoriteIds: os.listFavoriteIds.handler(({ context }) =>
      listFavoriteGameIds(favorites, getUserId(context)),
    ),

    addFavorite: os.addFavorite.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: GameNotFoundError, CONFLICT: GameFavoriteLimitReachedError }, () =>
        addFavoriteGame(favorites, getUserId(context), input.gameId),
      ),
    ),

    removeFavorite: os.removeFavorite.handler(({ input, context }) =>
      removeFavoriteGame(favorites, getUserId(context), input.gameId),
    ),

    listAdminProviders: os.listAdminProviders.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return listGameProvidersAdmin(providers, input);
    }),

    getAdminProvider: os.getAdminProvider.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return mapErrors({ NOT_FOUND: GameProviderNotFoundError }, () =>
        getGameProvider(providers, input.id),
      );
    }),

    createProvider: os.createProvider.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'create');
      return mapErrors(
        { CONFLICT: [GameProviderSlugTakenError, GameProviderVendorIdTakenError] },
        () => createGameProvider(providers, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    updateProvider: os.updateProvider.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameProviderNotFoundError,
          CONFLICT: [
            GameProviderSlugTakenError,
            GameProviderVendorIdTakenError,
            GameProviderMappingInUseError,
          ],
          BAD_REQUEST: GameProviderLogoHostNotAllowedError,
        },
        () => updateGameProvider(providers, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    listAdminCategories: os.listAdminCategories.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return listGameCategoriesAdmin(categories, input);
    }),

    getAdminCategory: os.getAdminCategory.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        getGameCategory(categories, input.id),
      );
    }),

    createCategory: os.createCategory.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'create');
      return mapErrors(
        {
          CONFLICT: GameCategorySlugTakenError,
          BAD_REQUEST: [
            GameCategoryRuleRequiredError,
            GameCategoryRuleInvalidError,
            GameCategoryRuleTooBroadError,
          ],
          SERVICE_UNAVAILABLE: GameCategoryRuleUnavailableError,
        },
        () =>
          createGameCategory(categories, {
            ...input,
            actorId: userId,
            ip,
            userAgent,
            authorizeRule: ruleReportingAccess(context),
          }),
      );
    }),

    updateCategory: os.updateCategory.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameCategoryNotFoundError,
          CONFLICT: [GameCategorySlugTakenError, GameCategoryUpdateContendedError],
          BAD_REQUEST: [
            GameSortConfigInvalidError,
            GameCategoryRuleRequiredError,
            GameCategoryRuleInvalidError,
            GameCategoryRuleTooBroadError,
          ],
          SERVICE_UNAVAILABLE: GameCategoryRuleUnavailableError,
        },
        () =>
          updateGameCategory(categories, {
            ...input,
            actorId: userId,
            ip,
            userAgent,
            authorizeRule: ruleReportingAccess(context),
          }),
      );
    }),

    listCategoryGames: os.listCategoryGames.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      const { id, page, limit } = input;
      return mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        listCategoryGames(categories, id, { page, limit }),
      );
    }),

    reorderCategoryGames: os.reorderCategoryGames.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameCategoryNotFoundError,
          BAD_REQUEST: [CategoryGameNotMemberError, GameSortConfigInvalidError],
        },
        () => reorderCategoryGames(categories, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    updateCategoryPins: os.updateCategoryPins.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameCategoryNotFoundError,
          BAD_REQUEST: CategoryGameNotMemberError,
        },
        () => updateCategoryPins(categories, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    previewCategoryRule: os.previewCategoryRule.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      await ruleReportingAccess(context)(input.rule);
      return mapErrors(
        {
          BAD_REQUEST: [GameCategoryRuleInvalidError, GameCategoryRuleTooBroadError],
          SERVICE_UNAVAILABLE: GameCategoryRuleUnavailableError,
        },
        () => previewCategoryRule(rules, input),
      );
    }),

    evaluateCategoryMembership: os.evaluateCategoryMembership.handler(
      async ({ input, context }) => {
        const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
        return mapErrors(
          {
            NOT_FOUND: GameCategoryNotFoundError,
            CONFLICT: [GameCategoryNotRuleManagedError, GameCategoryMembershipContendedError],
            BAD_REQUEST: [GameCategoryRuleInvalidError, GameCategoryRuleTooBroadError],
            SERVICE_UNAVAILABLE: GameCategoryRuleUnavailableError,
          },
          () =>
            evaluateCategoryMembership(membership, {
              categoryId: input.id,
              trigger: 'admin',
              actor: { actorId: userId, ip, userAgent },
              authorizeRule: ruleReportingAccess(context),
            }),
        );
      },
    ),

    getCategoryRuleOptions: os.getCategoryRuleOptions.handler(async ({ context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return listCategoryRuleOptions(rules);
    }),

    getSortOptions: os.getSortOptions.handler(async ({ context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return listSortOptions(sorts);
    }),

    listAdminTags: os.listAdminTags.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return listGameTagsAdmin(tags, input);
    }),

    getAdminTag: os.getAdminTag.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return mapErrors({ NOT_FOUND: GameTagNotFoundError }, () => getGameTag(tags, input.id));
    }),

    createTag: os.createTag.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'create');
      return mapErrors({ CONFLICT: GameTagNameTakenError }, () =>
        createGameTag(tags, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    updateTag: os.updateTag.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameTagNotFoundError,
          CONFLICT: GameTagNameTakenError,
        },
        () => updateGameTag(tags, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    deleteTag: os.deleteTag.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'delete');
      return mapErrors(
        { NOT_FOUND: GameTagNotFoundError, CONFLICT: GameTagSystemDeletionError },
        () => deleteGameTag(tags, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    updateGame: os.updateGame.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: [
            GameNotFoundError,
            GameProviderNotFoundError,
            GameCategoryNotFoundError,
            GameTagNotFoundError,
          ],
          CONFLICT: [
            GameSlugTakenError,
            GameAggregatorNotMappedError,
            GameCategoryRuleManagedError,
          ],
          BAD_REQUEST: GameThumbnailHostNotAllowedError,
        },
        () => updateGame(gaming, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    listAdminGames: os.listAdminGames.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      await geoFilterAccess(context, input);
      return mapErrors({ BAD_REQUEST: GameGeoFiltersUnavailableError }, () =>
        listGamesAdmin(gaming, input),
      );
    }),

    searchAdminGames: os.searchAdminGames.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      await geoFilterAccess(context, input);
      const { rules: rule, ...filters } = input;
      if (rule?.length) {
        await ruleReportingAccess(context)(rule);
      }
      return mapErrors(
        {
          BAD_REQUEST: [
            GameGeoFiltersUnavailableError,
            GameCategoryRuleInvalidError,
            GameSearchRuleTooBroadError,
          ],
          SERVICE_UNAVAILABLE: GameCategoryRuleUnavailableError,
        },
        async () =>
          listGamesAdmin(gaming, {
            ...filters,
            matchingGameIds: rule?.length ? await resolveSearchRuleGameIds(rules, rule) : undefined,
          }),
      );
    }),

    getCatalogStats: os.getCatalogStats.handler(async ({ context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return getCatalogStats(gaming);
    }),

    setGamesActive: os.setGamesActive.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
        setGamesActive(bulk, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    reviewGame: os.reviewGame.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        { NOT_FOUND: GameNotFoundError, CONFLICT: GameNotPendingReviewError },
        async () => {
          await reviewGame(bulk, { ...input, actorId: userId, ip, userAgent });
          return getAdminGame(gaming, input.id);
        },
      );
    }),

    reviewGames: os.reviewGames.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
        reviewGames(bulk, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    addGameTags: os.addGameTags.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        { NOT_FOUND: GameTagNotFoundError, BAD_REQUEST: GameBulkTooManyGamesError },
        () => addGameTags(bulk, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    addGameCategories: os.addGameCategories.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameCategoryNotFoundError,
          CONFLICT: GameCategoryRuleManagedError,
          BAD_REQUEST: GameBulkTooManyGamesError,
        },
        () => addGameCategories(bulk, { ...input, actorId: userId, ip, userAgent }),
      );
    }),
  });
}
