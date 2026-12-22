import type { GameCategoryRuleCatalog, GameSortCatalog } from '@openora/core/contracts';
import { DrizzleService } from '@openora/core/server';

export type GameSortDeps = {
  catalog: GameSortCatalog;
};

export type GameCategoryRuleDeps = {
  drizzle: DrizzleService;
  ruleCatalog: GameCategoryRuleCatalog;
};
