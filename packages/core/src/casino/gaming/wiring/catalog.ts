import {
  DRIZZLE,
  EVENT_BUS,
  optionalPort,
  type CoreTokenCatalog,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import {
  createCell,
  ADMIN_GAME_REPORTING,
  GAME_ADAPTER,
  GAME_CATALOG_READER,
  GAME_GEO_CHECK,
  GAMING_COMMANDS,
  IDENTITY_READER,
  PLAY_ELIGIBILITY,
  RG_LIMITS,
  RNG_ADAPTER,
  WALLET_COMMANDS,
} from '@openora/core/contracts';
import { createMockGameAdapter } from '../adapters/mock/mock-game-adapter.js';
import { createMockRngAdapter } from '../adapters/mock/mock-rng-adapter.js';
import { createGameCatalogReaderService } from '../adapters/game-catalog-reader.service.js';
import { createDrizzleAdminGameReporting } from '../admin-reporting.js';
import {
  gameCategoriesTool,
  gamesFindTool,
  topGamesTool,
  topProvidersTool,
} from '../contract/index.js';
import { findGames } from '../service/catalog/find-games.js';
import { topGames, topProviders } from '../service/catalog/top-games.js';
import {
  setGameAvailability,
  setGameAvailabilityInTransaction,
  projectLedgerGames,
  notifyGamesChanged,
} from '../service/catalog/set-game-availability.js';
import { findGameCategories } from '../service/category/create-game-category.js';
import { accumulateExternalRound } from '../service/round/end-round.js';
import type { GamingDeps } from '../service/shared/deps.js';
import type { MembershipServices } from './category.js';
import { allowedThumbnailHosts } from './shared.js';

export function provideCatalogPorts(ctx: PluginContext<CoreTokenCatalog>) {
  ctx.provide(GAME_ADAPTER, () => createMockGameAdapter());
  ctx.provide(RNG_ADAPTER, () => createMockRngAdapter());
  ctx.provide(ADMIN_GAME_REPORTING, (c) =>
    createDrizzleAdminGameReporting({ drizzle: c.get(DRIZZLE) }),
  );
  ctx.provide(GAME_CATALOG_READER, (c) =>
    createGameCatalogReaderService({ drizzle: c.get(DRIZZLE) }),
  );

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
}

export function lazyGamingDeps() {
  const deps = createCell<GamingDeps | null>(null);
  return (c: TypedContainer<CoreTokenCatalog>): GamingDeps => {
    const built = deps.get();
    if (built) {
      return built;
    }
    const made = {
      drizzle: c.get(DRIZZLE),
      events: c.get(EVENT_BUS),
      provider: c.get(GAME_ADAPTER),
      playEligibility: c.get(PLAY_ELIGIBILITY),
      walletCommands: c.get(WALLET_COMMANDS),
      identityReader: c.get(IDENTITY_READER),
      rgLimits: c.get(RG_LIMITS),
      gameGeoCheck: optionalPort(c, GAME_GEO_CHECK),
      allowedThumbnailHosts: allowedThumbnailHosts(c),
    };
    deps.set(made);
    return made;
  };
}

export function provideGamingCommands(
  ctx: PluginContext<CoreTokenCatalog>,
  gaming: (c: TypedContainer<CoreTokenCatalog>) => GamingDeps,
  membershipServices: (c: TypedContainer<CoreTokenCatalog>) => MembershipServices,
) {
  ctx.provide(GAMING_COMMANDS, (c) => ({
    accumulateExternalRound: (tx, args) => accumulateExternalRound(tx, args),
    setGameAvailability: (args) => setGameAvailability(gaming(c), args),
    setGameAvailabilityInTransaction: (tx, args) => setGameAvailabilityInTransaction(tx, args),
    notifyGamesCreated: async (args) => {
      await projectLedgerGames(gaming(c), args.gameIds);
      await membershipServices(c).triggers.notifyGamesCreated(args.gameIds);
    },
    notifyGamesChanged: (args) => notifyGamesChanged(gaming(c), args),
  }));
}
