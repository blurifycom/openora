import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import { CACHE, GAME_GEO_CHECK, IDENTITY_READER, PLAY_ELIGIBILITY } from '@openora/core/contracts';
import { createGamingRouter } from './router/index.js';
import { lazyGamingDeps, provideCatalogPorts, provideGamingCommands } from './wiring/catalog.js';
import { wireCategory } from './wiring/category.js';
import { wireLedgerGames } from './wiring/round.js';
import { allowedThumbnailHosts } from './wiring/shared.js';
import { wireUnansweredLaunches } from './wiring/unanswered-launches.js';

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
    provideCatalogPorts(ctx);
    const gaming = lazyGamingDeps();
    const category = wireCategory(ctx);
    const mountLedgerGames = wireLedgerGames(ctx);
    const mountUnansweredLaunches = wireUnansweredLaunches(ctx, gaming);

    ctx.routers.add('gaming', (c, options) => {
      const schedules = options?.mounted !== false;
      mountLedgerGames(c, schedules);
      mountUnansweredLaunches(c, schedules);
      const cache = c.get(CACHE);
      const categoryDeps = category.mount(c, { schedules, cache });
      const stores = { drizzle: c.get(DRIZZLE), events: c.get(EVENT_BUS) };
      return createGamingRouter({
        gaming: gaming(c),
        providers: { ...stores, allowedLogoHosts: allowedThumbnailHosts(c) },
        tags: stores,
        bulk: stores,
        favorites: { drizzle: stores.drizzle },
        adminGuard: c.get(ADMIN_GUARD),
        cache,
        ...categoryDeps,
      });
    });
    provideGamingCommands(ctx, gaming, category.membershipServices);
  },
} as const satisfies Plugin<CoreTokenCatalog>;
