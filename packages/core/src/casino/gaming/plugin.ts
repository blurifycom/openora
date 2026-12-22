import {
  optionalPort,
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  createLogger,
  retryUntilDone,
  type CoreTokenCatalog,
  type DrizzleService,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import {
  ADMIN_GAME_REPORTING,
  GAME_ADAPTER,
  GAME_CATALOG_READER,
  GAME_CATEGORY_RULE_CATALOG,
  GAME_GEO_CHECK,
  GAME_SORT_CATALOG,
  GAMING_COMMANDS,
  IDENTITY_READER,
  JOB_QUEUE,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY,
  RG_LIMITS,
  RNG_ADAPTER,
  WALLET_COMMANDS,
  createGameSortCatalog,
  createGameCategoryRuleCatalog,
  domainEventSchemas,
  CACHE,
  type CacheAdapter,
} from '@openora/core/contracts';
import { createDefaultGameCategoryRules } from './adapters/rules/index.js';
import {
  evaluateCategoryMembership,
  evaluateMembershipJob,
} from './service/category/evaluate-category-membership.js';
import {
  type GameCategoryMembershipDeps,
  createGamingDeps,
  type GamingDeps,
  type GameSortRankingDeps,
  type GameSortTriggerDeps,
  createGameProviderDeps,
} from './service/shared/deps.js';
import { GameCategoryMembershipTriggerService } from './service/category/game-category-membership-trigger.service.js';
import { type GameCategoryRuleDeps } from './service/shared/game-category-rule-deps.js';
import { createDefaultGameSorts } from './adapters/sort/index.js';
import { accumulateExternalRound } from './service/round/end-round.js';
import {
  setGameAvailability,
  setGameAvailabilityInTransaction,
  projectLedgerGames,
  notifyGamesChanged,
} from './service/catalog/set-game-availability.js';

import { rankGameCategory } from './service/category/rank-game-category.js';

import { invalidateCatalog } from './service/shared/cached-catalog.js';
import {
  rankOnGameUpdated,
  rankOnGamesBulkUpdated,
  rankOnProviderUpdated,
  rankOnGameAvailabilityChanged,
  rankOnGamesChanged,
  sweepGameCategoryRanks,
  scheduleRankSweep,
} from './service/category/sweep-game-category-ranks.js';

import { topGames, topProviders } from './service/catalog/top-games.js';
import { applyLedgerGames, reconcileLedgerGames } from './service/shared/apply-ledger-games.js';
import { findGames } from './service/catalog/find-games.js';
import { findGameCategories } from './service/category/create-game-category.js';
import { createGamingRouter } from './router/index.js';
import { MockGameAdapter } from './adapters/mock/mock-game-adapter.js';
import { MockRngAdapter } from './adapters/mock/mock-rng-adapter.js';
import { DrizzleAdminGameReporting } from './admin-reporting.js';
import { GameCatalogReaderService } from './adapters/game-catalog-reader.service.js';
import {
  GAME_CATEGORY_MEMBERSHIP_QUEUE,
  GAME_CATEGORY_MEMBERSHIP_SWEEP_QUEUE,
  GameCategoryMembershipJobSchema,
  GameCategoryMembershipSweepJobSchema,
  GAME_CATEGORY_RANK_QUEUE,
  GAME_CATEGORY_RANK_SWEEP_QUEUE,
  LEDGER_GAME_RECONCILE_QUEUE,
  LEDGER_GAME_RECONCILE_INTERVAL_MS,
  LedgerGameReconcileJobSchema,
  GameCategoryRankJobSchema,
  GameCategoryRankSweepJobSchema,
  gameCategoriesTool,
  gamesFindTool,
  topGamesTool,
  topProvidersTool,
} from './contract/index.js';

const logger = createLogger('gaming');

export default {
  id: 'gaming',
  requiresPorts: [PLAY_ELIGIBILITY, IDENTITY_READER],
  dependsOn: ['wallet'],
  controlPorts: [
    {
      port: GAME_GEO_CHECK,
      without: 'a game starts in a country it is restricted in',
      boundBy: 'compliance',
    },
  ],
  register(ctx) {
    ctx.provide(GAME_ADAPTER, () => new MockGameAdapter());
    ctx.provide(RNG_ADAPTER, () => new MockRngAdapter());
    ctx.provide(ADMIN_GAME_REPORTING, (c) => new DrizzleAdminGameReporting(c.get(DRIZZLE)));
    ctx.provide(GAME_CATALOG_READER, (c) => new GameCatalogReaderService(c.get(DRIZZLE)));

    ctx.mcp.tool(topGamesTool, (c) => {
      const reporting = c.get(ADMIN_GAME_REPORTING);
      return (input) => topGames(reporting, input);
    });
    ctx.mcp.tool(topProvidersTool, (c) => {
      const reporting = c.get(ADMIN_GAME_REPORTING);
      return (input) => topProviders(reporting, input);
    });
    ctx.mcp.tool(gamesFindTool, (c) => {
      const catalog = { drizzle: c.get(DRIZZLE) };
      return (input) => findGames(catalog, input);
    });
    ctx.mcp.tool(gameCategoriesTool, (c) => {
      const catalog = { drizzle: c.get(DRIZZLE) };
      return (input) => findGameCategories(catalog, input);
    });
    ctx.provide(GAME_SORT_CATALOG, (c) =>
      createGameSortCatalog(createDefaultGameSorts(c.get(DRIZZLE))),
    );

    let svc: GamingDeps | null = null;
    const gamingService = (c: TypedContainer<CoreTokenCatalog>) =>
      (svc ??= createGamingDeps(
        c.get(DRIZZLE),
        c.get(EVENT_BUS),
        c.get(GAME_ADAPTER),
        c.get(PLAY_ELIGIBILITY),
        c.get(WALLET_COMMANDS),
        c.get(IDENTITY_READER),
        c.get(RG_LIMITS),
        optionalPort(c, GAME_GEO_CHECK),
        c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).gaming.allowedThumbnailHosts : [],
      ));

    ctx.provide(GAME_CATEGORY_RULE_CATALOG, (c) =>
      createGameCategoryRuleCatalog(
        createDefaultGameCategoryRules(c.get(DRIZZLE), c.get(ADMIN_GAME_REPORTING)),
      ),
    );

    type MembershipServices = {
      rules: GameCategoryRuleDeps;
      membership: GameCategoryMembershipDeps;
      triggers: GameCategoryMembershipTriggerService;
    };
    let membershipRef: MembershipServices | null = null;
    const membershipServices = (c: TypedContainer<CoreTokenCatalog>): MembershipServices => {
      if (!membershipRef) {
        const rules = { drizzle: c.get(DRIZZLE), ruleCatalog: c.get(GAME_CATEGORY_RULE_CATALOG) };
        membershipRef = {
          rules,
          membership: {
            drizzle: c.get(DRIZZLE),
            events: c.get(EVENT_BUS),
            jobQueue: c.get(JOB_QUEUE),
            rules,
          },
          triggers: new GameCategoryMembershipTriggerService(
            c.get(DRIZZLE),
            c.get(EVENT_BUS),
            c.get(JOB_QUEUE),
            rules,
          ),
        };
      }
      return membershipRef;
    };

    let rankingRef: GameSortRankingDeps | null = null;
    let triggersRef: GameSortTriggerDeps | null = null;
    let catalogCacheRef: CacheAdapter | undefined;
    let drizzleRef: DrizzleService | undefined;
    const requireTriggers = () => {
      if (!triggersRef) {
        throw new Error('gaming: sort trigger service not constructed yet');
      }
      return triggersRef;
    };

    const requireMembership = () => {
      if (!membershipRef) {
        throw new Error('gaming: membership services not constructed yet');
      }
      return membershipRef;
    };
    ctx.events.on('gaming.game.updated', (payload) => {
      rankOnGameUpdated(requireTriggers(), payload);
      requireMembership().triggers.gameUpdated(payload);
    });
    ctx.events.on('gaming.games.bulk_updated', (payload) => {
      rankOnGamesBulkUpdated(requireTriggers(), payload);
      requireMembership().triggers.gamesBulkUpdated(payload);
    });
    ctx.events.on('gaming.provider.updated', (payload) => {
      rankOnProviderUpdated(requireTriggers(), payload);
      requireMembership().triggers.providerUpdated(payload);
    });
    ctx.events.on('gaming.game.availability_changed', (payload) => {
      rankOnGameAvailabilityChanged(requireTriggers(), payload);
      requireMembership().triggers.gameAvailabilityChanged(payload);
    });
    ctx.events.on('gaming.games.created', (payload) =>
      requireMembership().triggers.gamesCreated(payload),
    );
    ctx.events.on('gaming.games.changed', (payload) => {
      rankOnGamesChanged(requireTriggers(), payload);
      requireMembership().triggers.gamesChanged(payload);
    });
    ctx.events.on('gaming.ledger_game.projected', async (payload) => {
      if (!drizzleRef) {
        throw new Error('gaming: ledger projection not constructed yet');
      }
      const { games } = domainEventSchemas['gaming.ledger_game.projected'].parse(payload);
      await applyLedgerGames(drizzleRef.db, games);
    });
    ctx.events.on('gaming.tag.deleted', (payload) =>
      requireMembership().triggers.tagDeleted(payload),
    );

    ctx.jobs.worker({
      queue: GAME_CATEGORY_RANK_QUEUE,
      schema: GameCategoryRankJobSchema,
      handler: async ({ payload }) => {
        if (!rankingRef) {
          throw new Error('gaming: ranking service not constructed yet');
        }
        await rankGameCategory(rankingRef, payload.categoryId);
        await invalidateCatalog(catalogCacheRef);
      },
    });

    ctx.jobs.worker({
      queue: LEDGER_GAME_RECONCILE_QUEUE,
      schema: LedgerGameReconcileJobSchema,
      handler: async () => {
        if (!drizzleRef) {
          throw new Error('gaming: ledger projection not constructed yet');
        }
        const projected = await reconcileLedgerGames(drizzleRef.db);
        if (projected > 0) {
          logger.warn({ projected }, 'gaming: ledger_game reconcile projected unreported games');
        }
      },
    });

    ctx.jobs.worker({
      queue: GAME_CATEGORY_RANK_SWEEP_QUEUE,
      schema: GameCategoryRankSweepJobSchema,
      handler: async () => sweepGameCategoryRanks(requireTriggers()),
    });

    ctx.jobs.worker({
      queue: GAME_CATEGORY_MEMBERSHIP_QUEUE,
      schema: GameCategoryMembershipJobSchema,
      handler: async ({ payload }) => {
        await evaluateMembershipJob(requireMembership().membership, payload);
        await invalidateCatalog(catalogCacheRef);
      },
    });

    ctx.jobs.worker({
      queue: GAME_CATEGORY_MEMBERSHIP_SWEEP_QUEUE,
      schema: GameCategoryMembershipSweepJobSchema,
      handler: async () => {
        await requireMembership().triggers.sweep();
      },
    });

    ctx.routers.add('gaming', (c, options) => {
      drizzleRef = c.get(DRIZZLE);
      const bootBackfill = new AbortController();
      c.onDispose(() => bootBackfill.abort());
      const db = drizzleRef.db;
      void retryUntilDone(() => reconcileLedgerGames(db), {
        signal: bootBackfill.signal,
        onFailure: (err, retryInMs) =>
          logger.error({ err, retryInMs }, 'gaming: ledger_game boot backfill failed, retrying'),
      }).then((projected) => {
        if (projected !== undefined) {
          logger.info({ projected }, 'gaming: ledger_game backfilled at boot');
        }
      });
      const jobQueue = c.get(JOB_QUEUE);
      const schedules = options?.mounted !== false;
      if (schedules) {
        void jobQueue
          .schedule(
            LEDGER_GAME_RECONCILE_QUEUE,
            'gaming-ledger-game-reconcile',
            {},
            { everyMs: LEDGER_GAME_RECONCILE_INTERVAL_MS },
          )
          .catch((err: unknown) => {
            logger.error({ err }, 'gaming: ledger_game reconcile schedule failed');
          });
      }
      catalogCacheRef = c.get(CACHE);
      const sortCatalog = c.get(GAME_SORT_CATALOG);
      const sorts = { catalog: sortCatalog };
      rankingRef = { drizzle: c.get(DRIZZLE), sorts };
      triggersRef = { drizzle: c.get(DRIZZLE), jobQueue, catalog: sortCatalog };
      const { rules, membership, triggers } = membershipServices(c);
      if (schedules) {
        scheduleRankSweep(triggersRef);
        triggers.scheduleSweep();
      }
      return createGamingRouter({
        gaming: gamingService(c),
        providers: createGameProviderDeps(
          c.get(DRIZZLE),
          c.get(EVENT_BUS),
          c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).gaming.allowedThumbnailHosts : [],
        ),
        categories: {
          drizzle: c.get(DRIZZLE),
          events: c.get(EVENT_BUS),
          jobQueue,
          sorts,
          rules,
          membership: { evaluate: (args) => evaluateCategoryMembership(membership, args) },
        },
        tags: { drizzle: c.get(DRIZZLE), events: c.get(EVENT_BUS) },
        bulk: { drizzle: c.get(DRIZZLE), events: c.get(EVENT_BUS) },
        favorites: { drizzle: c.get(DRIZZLE) },
        adminGuard: c.get(ADMIN_GUARD),
        sorts,
        cache: catalogCacheRef,
        rules,
        membership,
      });
    });
    ctx.provide(GAMING_COMMANDS, (c) => ({
      accumulateExternalRound: (tx, args) => accumulateExternalRound(tx, args),
      setGameAvailability: (args) => setGameAvailability(gamingService(c), args),
      setGameAvailabilityInTransaction: (tx, args) => setGameAvailabilityInTransaction(tx, args),
      notifyGamesCreated: async (args) => {
        await projectLedgerGames(gamingService(c), args.gameIds);
        await membershipServices(c).triggers.notifyGamesCreated(args.gameIds);
      },
      notifyGamesChanged: (args) => notifyGamesChanged(gamingService(c), args),
    }));
  },
} as const satisfies Plugin<CoreTokenCatalog>;
