import type { LobbySectionCatalog, CacheAdapter } from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';

export const LOBBY_CACHE_TTL_MS = 30_000;

export const SECTION_OPERATION_CONCURRENCY = 5;

export type LobbyDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  sectionCatalog: LobbySectionCatalog;
  cache?: CacheAdapter;
};
