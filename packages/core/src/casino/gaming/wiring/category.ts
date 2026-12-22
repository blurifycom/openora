import {
  DRIZZLE,
  EVENT_BUS,
  type CoreTokenCatalog,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import {
  createCell,
  ADMIN_GAME_REPORTING,
  GAME_CATEGORY_RULE_CATALOG,
  GAME_SORT_CATALOG,
  JOB_QUEUE,
  createGameSortCatalog,
  createGameCategoryRuleCatalog,
  type CacheAdapter,
} from '@openora/core/contracts';
import { createDefaultGameCategoryRules } from '../adapters/rules/index.js';
import { createDefaultGameSorts } from '../adapters/sort/index.js';
import {
  GAME_CATEGORY_MEMBERSHIP_QUEUE,
  GAME_CATEGORY_MEMBERSHIP_SWEEP_QUEUE,
  GameCategoryMembershipJobSchema,
  GameCategoryMembershipSweepJobSchema,
  GAME_CATEGORY_RANK_QUEUE,
  GAME_CATEGORY_RANK_SWEEP_QUEUE,
  GameCategoryRankJobSchema,
  GameCategoryRankSweepJobSchema,
} from '../contract/index.js';
import {
  evaluateCategoryMembership,
  evaluateMembershipJob,
} from '../service/category/evaluate-category-membership.js';
import {
  createGameCategoryMembershipTriggerService,
  type GameCategoryMembershipTriggerService,
} from '../service/category/game-category-membership-trigger.service.js';
import { rankGameCategory } from '../service/category/rank-game-category.js';
import {
  rankOnGameUpdated,
  rankOnGamesBulkUpdated,
  rankOnProviderUpdated,
  rankOnGameAvailabilityChanged,
  rankOnGamesChanged,
  sweepGameCategoryRanks,
  scheduleRankSweep,
} from '../service/category/sweep-game-category-ranks.js';
import { invalidateCatalog } from '../service/shared/cached-catalog.js';
import type {
  GameCategoryMembershipDeps,
  GameSortRankingDeps,
  GameSortTriggerDeps,
} from '../service/shared/deps.js';
import type { GameCategoryRuleDeps } from '../service/shared/game-category-rule-deps.js';

export type MembershipServices = {
  rules: GameCategoryRuleDeps;
  membership: GameCategoryMembershipDeps;
  triggers: GameCategoryMembershipTriggerService;
};

function constructed<T>(value: T | null, name: string): T {
  if (!value) {
    throw new Error(`gaming: ${name} not constructed yet`);
  }
  return value;
}

function createMembershipServices(c: TypedContainer<CoreTokenCatalog>): MembershipServices {
  const rules = { drizzle: c.get(DRIZZLE), ruleCatalog: c.get(GAME_CATEGORY_RULE_CATALOG) };
  return {
    rules,
    membership: {
      drizzle: c.get(DRIZZLE),
      events: c.get(EVENT_BUS),
      jobQueue: c.get(JOB_QUEUE),
      rules,
    },
    triggers: createGameCategoryMembershipTriggerService({
      drizzle: c.get(DRIZZLE),
      events: c.get(EVENT_BUS),
      jobQueue: c.get(JOB_QUEUE),
      rules,
    }),
  };
}

export function wireCategory(ctx: PluginContext<CoreTokenCatalog>) {
  ctx.provide(GAME_SORT_CATALOG, (c) =>
    createGameSortCatalog(createDefaultGameSorts(c.get(DRIZZLE))),
  );
  ctx.provide(GAME_CATEGORY_RULE_CATALOG, (c) =>
    createGameCategoryRuleCatalog(
      createDefaultGameCategoryRules(c.get(DRIZZLE), c.get(ADMIN_GAME_REPORTING)),
    ),
  );

  const membershipCell = createCell<MembershipServices | null>(null);
  const membershipServices = (c: TypedContainer<CoreTokenCatalog>): MembershipServices => {
    const built = membershipCell.get();
    if (built) {
      return built;
    }
    const made = createMembershipServices(c);
    membershipCell.set(made);
    return made;
  };
  const rankingCell = createCell<GameSortRankingDeps | null>(null);
  const triggersCell = createCell<GameSortTriggerDeps | null>(null);
  const catalogCache = createCell<CacheAdapter | undefined>(undefined);

  const requireRanking = () => constructed(rankingCell.get(), 'ranking service');
  const requireTriggers = () => constructed(triggersCell.get(), 'sort trigger service');
  const requireMembership = () => constructed(membershipCell.get(), 'membership services');

  subscribeCategoryTriggers(ctx, requireTriggers, () => requireMembership().triggers);

  registerCategoryWorkers(ctx, {
    ranking: requireRanking,
    sortTriggers: requireTriggers,
    membership: requireMembership,
    cache: () => catalogCache.get(),
  });

  const mount = (
    c: TypedContainer<CoreTokenCatalog>,
    { schedules, cache }: { schedules: boolean; cache: CacheAdapter | undefined },
  ) => {
    const jobQueue = c.get(JOB_QUEUE);
    catalogCache.set(cache);
    const sortCatalog = c.get(GAME_SORT_CATALOG);
    const sorts = { catalog: sortCatalog };
    rankingCell.set({ drizzle: c.get(DRIZZLE), sorts });
    const sortTriggers = { drizzle: c.get(DRIZZLE), jobQueue, catalog: sortCatalog };
    triggersCell.set(sortTriggers);
    const { rules, membership, triggers } = membershipServices(c);
    if (schedules) {
      scheduleRankSweep(sortTriggers);
      triggers.scheduleSweep();
    }
    return {
      categories: {
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        jobQueue,
        sorts,
        rules,
        membership: {
          evaluate: (args: Parameters<typeof evaluateCategoryMembership>[1]) =>
            evaluateCategoryMembership(membership, args),
        },
      },
      sorts,
      rules,
      membership,
    };
  };

  return { membershipServices, mount };
}

function subscribeCategoryTriggers(
  ctx: PluginContext<CoreTokenCatalog>,
  sortTriggers: () => GameSortTriggerDeps,
  membershipTriggers: () => GameCategoryMembershipTriggerService,
) {
  ctx.events.on('gaming.game.updated', (payload) => {
    rankOnGameUpdated(sortTriggers(), payload);
    membershipTriggers().gameUpdated(payload);
  });
  ctx.events.on('gaming.games.bulk_updated', (payload) => {
    rankOnGamesBulkUpdated(sortTriggers(), payload);
    membershipTriggers().gamesBulkUpdated(payload);
  });
  ctx.events.on('gaming.provider.updated', (payload) => {
    rankOnProviderUpdated(sortTriggers(), payload);
    membershipTriggers().providerUpdated(payload);
  });
  ctx.events.on('gaming.game.availability_changed', (payload) => {
    rankOnGameAvailabilityChanged(sortTriggers(), payload);
    membershipTriggers().gameAvailabilityChanged(payload);
  });
  ctx.events.on('gaming.games.created', (payload) => membershipTriggers().gamesCreated(payload));
  ctx.events.on('gaming.games.changed', (payload) => {
    rankOnGamesChanged(sortTriggers(), payload);
    membershipTriggers().gamesChanged(payload);
  });
  ctx.events.on('gaming.tag.deleted', (payload) => membershipTriggers().tagDeleted(payload));
}

function registerCategoryWorkers(
  ctx: PluginContext<CoreTokenCatalog>,
  {
    ranking,
    sortTriggers,
    membership,
    cache,
  }: {
    ranking: () => GameSortRankingDeps;
    sortTriggers: () => GameSortTriggerDeps;
    membership: () => MembershipServices;
    cache: () => CacheAdapter | undefined;
  },
) {
  ctx.jobs.worker({
    queue: GAME_CATEGORY_RANK_QUEUE,
    schema: GameCategoryRankJobSchema,
    handler: async ({ payload }) => {
      await rankGameCategory(ranking(), payload.categoryId);
      await invalidateCatalog(cache());
    },
  });

  ctx.jobs.worker({
    queue: GAME_CATEGORY_RANK_SWEEP_QUEUE,
    schema: GameCategoryRankSweepJobSchema,
    handler: async () => sweepGameCategoryRanks(sortTriggers()),
  });

  ctx.jobs.worker({
    queue: GAME_CATEGORY_MEMBERSHIP_QUEUE,
    schema: GameCategoryMembershipJobSchema,
    handler: async ({ payload }) => {
      await evaluateMembershipJob(membership().membership, payload);
      await invalidateCatalog(cache());
    },
  });

  ctx.jobs.worker({
    queue: GAME_CATEGORY_MEMBERSHIP_SWEEP_QUEUE,
    schema: GameCategoryMembershipSweepJobSchema,
    handler: async () => {
      await membership().triggers.sweep();
    },
  });
}
