import { actorFields, mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { GameCategoryNotFoundError } from '../service/shared/shared.errors.js';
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
  previewCategoryRule,
  listCategoryRuleOptions,
} from '../service/category/resolve-rule-game-ids.js';
import { listSortOptions } from '../service/category/resolve-sort-patch.js';
import { cachedCatalog, catalogCacheKeys } from '../service/shared/cached-catalog.js';
import { ruleReportingAccess, type GamingOs, type GamingRouterDeps } from './shared.js';

function categoryReadRoutes(
  os: GamingOs,
  { categories, cache }: GamingRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'game-config', 'view');

  return {
    listCategories: os.listCategories.handler(({ input }) =>
      cachedCatalog(cache, catalogCacheKeys.categories(input), () =>
        listActiveGameCategories(categories, input),
      ),
    ),

    getCategoryBySlug: os.getCategoryBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        cachedCatalog(cache, catalogCacheKeys.category(input.slug), () =>
          getActiveGameCategoryBySlug(categories, input.slug),
        ),
      ),
    ),

    listAdminCategories: os.listAdminCategories
      .use(canView)
      .handler(({ input }) => listGameCategoriesAdmin(categories, input)),

    getAdminCategory: os.getAdminCategory
      .use(canView)
      .handler(({ input }) =>
        mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
          getGameCategory(categories, input.id),
        ),
      ),

    listCategoryGames: os.listCategoryGames.use(canView).handler(({ input }) => {
      const { id, page, limit } = input;
      return mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        listCategoryGames(categories, id, { page, limit }),
      );
    }),
  };
}

function categoryWriteRoutes(
  os: GamingOs,
  { categories, rules }: GamingRouterDeps,
  adminGuard: AdminGuard,
) {
  const canUpdate = requireAdmin(adminGuard, 'game-config', 'update');

  return {
    createCategory: os.createCategory
      .use(requireAdmin(adminGuard, 'game-config', 'create'))
      .handler(({ input, context }) =>
        createGameCategory(categories, {
          ...input,
          ...actorFields(context.admin),
          authorizeRule: ruleReportingAccess(rules, adminGuard, context),
        }),
      ),

    updateCategory: os.updateCategory.use(canUpdate).handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
        updateGameCategory(categories, {
          ...input,
          ...actorFields(context.admin),
          authorizeRule: ruleReportingAccess(rules, adminGuard, context),
        }),
      ),
    ),

    reorderCategoryGames: os.reorderCategoryGames
      .use(canUpdate)
      .handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
          reorderCategoryGames(categories, { ...input, ...actorFields(context.admin) }),
        ),
      ),

    updateCategoryPins: os.updateCategoryPins
      .use(canUpdate)
      .handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
          updateCategoryPins(categories, { ...input, ...actorFields(context.admin) }),
        ),
      ),
  };
}

function categoryRuleRoutes(
  os: GamingOs,
  { rules, membership, sorts }: GamingRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'game-config', 'view');

  return {
    previewCategoryRule: os.previewCategoryRule.use(canView).handler(async ({ input, context }) => {
      await ruleReportingAccess(rules, adminGuard, context)(input.rule);
      return previewCategoryRule(rules, input);
    }),

    evaluateCategoryMembership: os.evaluateCategoryMembership
      .use(requireAdmin(adminGuard, 'game-config', 'update'))
      .handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GameCategoryNotFoundError }, () =>
          evaluateCategoryMembership(membership, {
            categoryId: input.id,
            trigger: 'admin',
            actor: actorFields(context.admin),
            authorizeRule: ruleReportingAccess(rules, adminGuard, context),
          }),
        ),
      ),

    getCategoryRuleOptions: os.getCategoryRuleOptions
      .use(canView)
      .handler(() => listCategoryRuleOptions(rules)),

    getSortOptions: os.getSortOptions.use(canView).handler(() => listSortOptions(sorts)),
  };
}

export function categoryRouter(os: GamingOs, deps: GamingRouterDeps, adminGuard: AdminGuard) {
  return {
    ...categoryReadRoutes(os, deps, adminGuard),
    ...categoryWriteRoutes(os, deps, adminGuard),
    ...categoryRuleRoutes(os, deps, adminGuard),
  };
}
