import { implement } from '@orpc/server';
import { getUserId, mapErrors, type AdminGuard, type OssContext } from '@openora/core/server';
import { GameSortService, GameSortConfigInvalidError } from '../service/game-sort.service.js';
import {
  gamingContract,
  gamingAdminContract,
  type ListAdminGamesInput,
  type ListGamesInput,
} from '../contract/index.js';
import {
  GamingService,
  GameNotFoundError,
  GameRoundNotFoundError,
  GameSlugTakenError,
  GameAggregatorNotMappedError,
  GameThumbnailHostNotAllowedError,
  RgRestrictedError,
  InsufficientBalanceError,
  GameGeoRestrictedError,
  GameGeoFiltersUnavailableError,
} from '../service/gaming.service.js';
import {
  GameCategoryService,
  GameCategoryNotFoundError,
  GameCategorySlugTakenError,
  GameCategoryRuleRequiredError,
  GameCategoryUpdateContendedError,
  CategoryGameNotMemberError,
} from '../service/game-category.service.js';
import {
  GameCategoryMembershipService,
  GameCategoryMembershipContendedError,
  GameCategoryNotRuleManagedError,
  GameCategoryRuleManagedError,
} from '../service/game-category-membership.service.js';
import {
  GameCategoryRuleService,
  GameCategoryRuleInvalidError,
  GameCategoryRuleTooBroadError,
  GameCategoryRuleUnavailableError,
  GameSearchRuleTooBroadError,
  type GameCategoryRuleAuthorizer,
} from '../service/game-category-rule.service.js';
import {
  GameTagService,
  GameTagNameTakenError,
  GameTagNotFoundError,
  GameTagSystemDeletionError,
} from '../service/game-tag.service.js';
import {
  GameProviderService,
  GameProviderLogoHostNotAllowedError,
  GameProviderNotFoundError,
  GameProviderSlugTakenError,
  GameProviderVendorIdTakenError,
  GameProviderMappingInUseError,
} from '../service/game-provider.service.js';
import { GameBulkService, GameNotPendingReviewError } from '../service/game-bulk.service.js';
import { catalogCacheKeys } from '../service/game-catalog-cache.service.js';
import {
  cachedCatalog,
  cachedCatalogSearch,
  invalidateCatalog,
  limitCatalogSearch,
  normalizeSearchTerm,
} from '../../shared/catalog-cache.js';
import {
  GameFavoriteService,
  GameFavoriteLimitReachedError,
} from '../service/game-favorite.service.js';
import {
  GameBulkTooManyGamesError,
  GamingUnknownGameError,
  MaxBetExceededError,
  RgLimitExceededError,
  LedgerProjectionStaleError,
  type CacheAdapter,
  type ClientMeta,
  type RateLimiterAdapter,
  type RateLimitKey,
} from '@openora/core/contracts';

const CATALOG_MUTATIONS: ReadonlySet<string> = new Set(
  Object.entries(gamingAdminContract)
    .filter(([, procedure]) => procedure['~orpc'].route.method !== 'GET')
    .map(([name]) => name),
);

type PublicGamesDeps = {
  gaming: GamingService;
  cache?: CacheAdapter | undefined;
  limiter?: RateLimiterAdapter<RateLimitKey> | undefined;
};

async function listPublicGames(
  { gaming, cache, limiter }: PublicGamesDeps,
  input: ListGamesInput,
  ip: ClientMeta['ip'],
) {
  if (!input.q) {
    return cachedCatalog(cache, catalogCacheKeys.games(input), () => gaming.listGamesPublic(input));
  }
  await limitCatalogSearch(limiter, ip);
  const search = { ...input, q: normalizeSearchTerm(input.q) };
  return cachedCatalogSearch(cache, 'games', search, () => gaming.listGamesPublic(search));
}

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
  limiter,
}: {
  gaming: GamingService;
  providers: GameProviderService;
  categories: GameCategoryService;
  rules: GameCategoryRuleService;
  membership: GameCategoryMembershipService;
  tags: GameTagService;
  bulk: GameBulkService;
  favorites: GameFavoriteService;
  adminGuard: AdminGuard;
  sorts: GameSortService;
  cache?: CacheAdapter;
  limiter?: RateLimiterAdapter<RateLimitKey>;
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
      if (rules.exposesReporting(rule)) {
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
    listGames: os.listGames.handler(({ input, context }) =>
      listPublicGames({ gaming, cache, limiter }, input, context.clientMeta.ip),
    ),

    getGame: os.getGame.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameNotFoundError }, () =>
        catalog(catalogCacheKeys.game(input.id), () =>
          gaming.getGame(input.id, { activeOnly: true }),
        ),
      ),
    ),

    getGameBySlug: os.getGameBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameNotFoundError }, () =>
        catalog(catalogCacheKeys.gameBySlug(input.slug), () =>
          gaming.getGameBySlug(input.slug, { activeOnly: true }),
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
          gaming.startRound(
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
        gaming.endRound(getUserId(context), input.roundId),
      ),
    ),

    listRounds: os.listRounds.handler(({ context }) => gaming.getUserRounds(getUserId(context))),

    listProviders: os.listProviders.handler(({ input }) =>
      catalog(catalogCacheKeys.providers(input), () => providers.listActiveProviders(input)),
    ),

    getProviderBySlug: os.getProviderBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameProviderNotFoundError }, () =>
        catalog(catalogCacheKeys.provider(input.slug), () =>
          providers.getActiveProviderBySlug(input.slug),
        ),
      ),
    ),

    listCategories: os.listCategories.handler(({ input }) =>
      catalog(catalogCacheKeys.categories(input), () => categories.listActiveCategories(input)),
    ),

    getCategoryBySlug: os.getCategoryBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        catalog(catalogCacheKeys.category(input.slug), () =>
          categories.getActiveCategoryBySlug(input.slug),
        ),
      ),
    ),

    listFavorites: os.listFavorites.handler(({ context }) =>
      favorites.listFavorites(getUserId(context)),
    ),

    listFavoriteIds: os.listFavoriteIds.handler(({ context }) =>
      favorites.listFavoriteIds(getUserId(context)),
    ),

    addFavorite: os.addFavorite.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: GameNotFoundError, CONFLICT: GameFavoriteLimitReachedError }, () =>
        favorites.addFavorite(getUserId(context), input.gameId),
      ),
    ),

    removeFavorite: os.removeFavorite.handler(({ input, context }) =>
      favorites.removeFavorite(getUserId(context), input.gameId),
    ),

    listAdminProviders: os.listAdminProviders.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return providers.listProvidersAdmin(input);
    }),

    getAdminProvider: os.getAdminProvider.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return mapErrors({ NOT_FOUND: GameProviderNotFoundError }, () =>
        providers.getProvider(input.id),
      );
    }),

    createProvider: os.createProvider.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'create');
      return mapErrors(
        { CONFLICT: [GameProviderSlugTakenError, GameProviderVendorIdTakenError] },
        () => providers.createProvider({ ...input, actorId: userId, ip, userAgent }),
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
        () => providers.updateProvider({ ...input, actorId: userId, ip, userAgent }),
      );
    }),

    listAdminCategories: os.listAdminCategories.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return categories.listCategoriesAdmin(input);
    }),

    getAdminCategory: os.getAdminCategory.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        categories.getCategory(input.id),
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
          categories.createCategory({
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
          categories.updateCategory({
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
        categories.listCategoryGames(id, { page, limit }),
      );
    }),

    reorderCategoryGames: os.reorderCategoryGames.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameCategoryNotFoundError,
          BAD_REQUEST: [CategoryGameNotMemberError, GameSortConfigInvalidError],
        },
        () => categories.reorderCategoryGames({ ...input, actorId: userId, ip, userAgent }),
      );
    }),

    updateCategoryPins: os.updateCategoryPins.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameCategoryNotFoundError,
          BAD_REQUEST: CategoryGameNotMemberError,
        },
        () => categories.updateCategoryPins({ ...input, actorId: userId, ip, userAgent }),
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
        () => rules.preview(input),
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
            membership.evaluate({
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
      return rules.listRuleOptions();
    }),

    getSortOptions: os.getSortOptions.handler(async ({ context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return sorts.listOptions();
    }),

    listAdminTags: os.listAdminTags.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return tags.listTagsAdmin(input);
    }),

    getAdminTag: os.getAdminTag.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return mapErrors({ NOT_FOUND: GameTagNotFoundError }, () => tags.getTag(input.id));
    }),

    createTag: os.createTag.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'create');
      return mapErrors({ CONFLICT: GameTagNameTakenError }, () =>
        tags.createTag({ ...input, actorId: userId, ip, userAgent }),
      );
    }),

    updateTag: os.updateTag.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        {
          NOT_FOUND: GameTagNotFoundError,
          CONFLICT: GameTagNameTakenError,
        },
        () => tags.updateTag({ ...input, actorId: userId, ip, userAgent }),
      );
    }),

    deleteTag: os.deleteTag.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'delete');
      return mapErrors(
        { NOT_FOUND: GameTagNotFoundError, CONFLICT: GameTagSystemDeletionError },
        () => tags.deleteTag({ ...input, actorId: userId, ip, userAgent }),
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
        () => gaming.updateGame({ ...input, actorId: userId, ip, userAgent }),
      );
    }),

    listAdminGames: os.listAdminGames.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      await geoFilterAccess(context, input);
      return mapErrors({ BAD_REQUEST: GameGeoFiltersUnavailableError }, () =>
        gaming.listGamesAdmin(input),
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
          gaming.listGamesAdmin({
            ...filters,
            matchingGameIds: rule?.length ? await rules.resolveSearchGameIds(rule) : undefined,
          }),
      );
    }),

    getCatalogStats: os.getCatalogStats.handler(async ({ context }) => {
      await adminGuard.assert(context, 'game-config', 'view');
      return gaming.getCatalogStats();
    }),

    setGamesActive: os.setGamesActive.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
        bulk.setGamesActive({ ...input, actorId: userId, ip, userAgent }),
      );
    }),

    reviewGame: os.reviewGame.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        { NOT_FOUND: GameNotFoundError, CONFLICT: GameNotPendingReviewError },
        async () => {
          await bulk.reviewGame({ ...input, actorId: userId, ip, userAgent });
          return gaming.getAdminGame(input.id);
        },
      );
    }),

    reviewGames: os.reviewGames.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
        bulk.reviewGames({ ...input, actorId: userId, ip, userAgent }),
      );
    }),

    addGameTags: os.addGameTags.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'game-config', 'update');
      return mapErrors(
        { NOT_FOUND: GameTagNotFoundError, BAD_REQUEST: GameBulkTooManyGamesError },
        () => bulk.addGameTags({ ...input, actorId: userId, ip, userAgent }),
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
        () => bulk.addGameCategories({ ...input, actorId: userId, ip, userAgent }),
      );
    }),
  });
}
