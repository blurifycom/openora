import { implementContract, type AdminGuard, type OssContext } from '@openora/core/server';
import { type CacheAdapter } from '@openora/core/contracts';
import { gamingContract, gamingAdminContract } from '../contract/index.js';
import { invalidateCatalog } from '../service/shared/cached-catalog.js';
import {
  type GameSortDeps,
  type GameCategoryRuleDeps,
} from '../service/shared/game-category-rule-deps.js';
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
  ruleExposesReporting,
  type GameCategoryRuleAuthorizer,
} from '../service/category/resolve-rule-game-ids.js';

const CATALOG_MUTATIONS: ReadonlySet<string> = new Set(
  Object.entries(gamingAdminContract)
    .filter(([, procedure]) => procedure['~orpc'].route.method !== 'GET')
    .map(([name]) => name),
);

export type GamingRouterDeps = {
  gaming: GamingDeps;
  providers: GameProviderDeps;
  categories: GameCategoryDeps;
  rules: GameCategoryRuleDeps;
  membership: GameCategoryMembershipDeps;
  tags: GameTagDeps;
  bulk: GameBulkDeps;
  favorites: GameFavoriteDeps;
  sorts: GameSortDeps;
  cache?: CacheAdapter;
};

export function gamingImplementer(cache: CacheAdapter | undefined) {
  return implementContract({ ...gamingContract, ...gamingAdminContract }).use(
    async ({ path, next }) => {
      const result = await next();
      if (CATALOG_MUTATIONS.has(path.slice(1).join('.'))) {
        await invalidateCatalog(cache);
      }
      return result;
    },
  );
}

export type GamingOs = ReturnType<typeof gamingImplementer>;

export function ruleReportingAccess(
  rules: GameCategoryRuleDeps,
  adminGuard: AdminGuard,
  context: OssContext,
): GameCategoryRuleAuthorizer {
  return async (rule) => {
    if (ruleExposesReporting(rules, rule)) {
      await adminGuard.assert(context, 'report', 'view');
    }
  };
}
