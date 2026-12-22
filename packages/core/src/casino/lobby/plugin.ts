import {
  DRIZZLE,
  EVENT_BUS,
  ADMIN_GUARD,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import {
  CACHE,
  LOBBY_SECTION_CATALOG,
  PLATFORM_CONFIG,
  createLobbySectionCatalog,
} from '@openora/core/contracts';
import { createLobbyRouter } from './router/index.js';

export default {
  id: 'lobby',
  register(ctx) {
    ctx.provide(LOBBY_SECTION_CATALOG, () => createLobbySectionCatalog([]));
    ctx.routers.add('lobby', (c) =>
      createLobbyRouter({
        lobby: {
          drizzle: c.get(DRIZZLE),
          events: c.get(EVENT_BUS),
          sectionCatalog: c.get(LOBBY_SECTION_CATALOG),
          cache: c.get(CACHE),
        },
        adminGuard: c.get(ADMIN_GUARD),
        keyedLayouts: c.has(PLATFORM_CONFIG) && c.get(PLATFORM_CONFIG).lobby.keyedLayouts,
      }),
    );
  },
} as const satisfies Plugin<CoreTokenCatalog>;
