import {
  actorFields,
  mapErrors,
  requireAdmin,
  type AdminGuard,
  type OssContext,
} from '@openora/core/server';
import { GameBulkTooManyGamesError } from '@openora/core/contracts';
import { type ListAdminGamesInput } from '../contract/index.js';
import { GameCategoryNotFoundError } from '../service/shared/shared.errors.js';
import { GameProviderNotFoundError } from '../service/provider/provider.errors.js';
import { listGamesPublic } from '../service/catalog/list-games.js';
import { getGame, getGameBySlug, getAdminGame } from '../service/catalog/get-game.js';
import { updateGame } from '../service/catalog/update-game.js';
import { listGamesAdmin, getCatalogStats } from '../service/catalog/list-games-admin.js';
import { setGamesActive } from '../service/catalog/set-games-active.js';
import { reviewGame, reviewGames } from '../service/catalog/review-games.js';
import { addGameTags, addGameCategories } from '../service/catalog/add-game-tags.js';
import { resolveSearchRuleGameIds } from '../service/category/resolve-rule-game-ids.js';
import { cachedCatalog, catalogCacheKeys } from '../service/shared/cached-catalog.js';
import { ruleReportingAccess, type GamingOs, type GamingRouterDeps } from './shared.js';

async function geoFilterAccess(
  adminGuard: AdminGuard,
  context: OssContext,
  input: ListAdminGamesInput,
) {
  if (input.geoBlocked !== undefined || input.geoBlockedCountries || input.geoAvailableCountries) {
    await adminGuard.assert(context, 'compliance', 'view');
  }
}

function catalogReadRoutes(os: GamingOs, { gaming, cache }: GamingRouterDeps) {
  return {
    listGames: os.listGames.handler(({ input }) =>
      input.q
        ? listGamesPublic(gaming, input)
        : cachedCatalog(cache, catalogCacheKeys.games(input), () => listGamesPublic(gaming, input)),
    ),

    getGame: os.getGame.handler(({ input }) =>
      cachedCatalog(cache, catalogCacheKeys.game(input.id), () =>
        getGame(gaming, input.id, { activeOnly: true }),
      ),
    ),

    getGameBySlug: os.getGameBySlug.handler(({ input }) =>
      cachedCatalog(cache, catalogCacheKeys.gameBySlug(input.slug), () =>
        getGameBySlug(gaming, input.slug, { activeOnly: true }),
      ),
    ),
  };
}

function catalogSearchRoutes(
  os: GamingOs,
  { gaming, rules }: GamingRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'game-config', 'view');

  return {
    listAdminGames: os.listAdminGames.use(canView).handler(async ({ input, context }) => {
      await geoFilterAccess(adminGuard, context, input);
      return listGamesAdmin(gaming, input);
    }),

    searchAdminGames: os.searchAdminGames.use(canView).handler(async ({ input, context }) => {
      await geoFilterAccess(adminGuard, context, input);
      const { rules: rule, ...filters } = input;
      if (rule?.length) {
        await ruleReportingAccess(rules, adminGuard, context)(rule);
      }
      return listGamesAdmin(gaming, {
        ...filters,
        matchingGameIds: rule?.length ? await resolveSearchRuleGameIds(rules, rule) : undefined,
      });
    }),

    getCatalogStats: os.getCatalogStats.use(canView).handler(() => getCatalogStats(gaming)),
  };
}

function catalogWriteRoutes(
  os: GamingOs,
  { gaming, bulk }: GamingRouterDeps,
  adminGuard: AdminGuard,
) {
  const canUpdate = requireAdmin(adminGuard, 'game-config', 'update');

  return {
    updateGame: os.updateGame
      .use(canUpdate)
      .handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: [GameProviderNotFoundError, GameCategoryNotFoundError] }, () =>
          updateGame(gaming, { ...input, ...actorFields(context.admin) }),
        ),
      ),

    setGamesActive: os.setGamesActive
      .use(canUpdate)
      .handler(({ input, context }) =>
        mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
          setGamesActive(bulk, { ...input, ...actorFields(context.admin) }),
        ),
      ),

    reviewGame: os.reviewGame.use(canUpdate).handler(async ({ input, context }) => {
      await reviewGame(bulk, { ...input, ...actorFields(context.admin) });
      return getAdminGame(gaming, input.id);
    }),
  };
}

function catalogBulkRoutes(os: GamingOs, { bulk }: GamingRouterDeps, adminGuard: AdminGuard) {
  const canUpdate = requireAdmin(adminGuard, 'game-config', 'update');

  return {
    reviewGames: os.reviewGames
      .use(canUpdate)
      .handler(({ input, context }) =>
        mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
          reviewGames(bulk, { ...input, ...actorFields(context.admin) }),
        ),
      ),

    addGameTags: os.addGameTags
      .use(canUpdate)
      .handler(({ input, context }) =>
        mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
          addGameTags(bulk, { ...input, ...actorFields(context.admin) }),
        ),
      ),

    addGameCategories: os.addGameCategories
      .use(canUpdate)
      .handler(({ input, context }) =>
        mapErrors(
          { NOT_FOUND: GameCategoryNotFoundError, BAD_REQUEST: GameBulkTooManyGamesError },
          () => addGameCategories(bulk, { ...input, ...actorFields(context.admin) }),
        ),
      ),
  };
}

export function catalogRouter(os: GamingOs, deps: GamingRouterDeps, adminGuard: AdminGuard) {
  return {
    ...catalogReadRoutes(os, deps),
    ...catalogSearchRoutes(os, deps, adminGuard),
    ...catalogWriteRoutes(os, deps, adminGuard),
    ...catalogBulkRoutes(os, deps, adminGuard),
  };
}
