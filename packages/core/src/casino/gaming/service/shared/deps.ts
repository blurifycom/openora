import type {
  JobQueueAdapter,
  GameSortCatalog,
  GameAdapter,
  PlayEligibilityPort,
  WalletCommands,
  IdentityReader,
  RgLimitsPort,
  GameGeoCheckPort,
} from '@openora/core/contracts';
import { type DrizzleService, type EventBus } from '@openora/core/server';

import type { GameSortDeps, GameCategoryRuleDeps } from './game-category-rule-deps.js';

import type { CatalogActor } from '../../../shared/game-catalog.js';
import type { GameCategoryRuleAuthorizer } from '../category/resolve-rule-game-ids.js';

export type GamingDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  provider: GameAdapter;
  playEligibility: PlayEligibilityPort;
  walletCommands: WalletCommands;
  identityReader: IdentityReader;
  rgLimits?: RgLimitsPort;
  gameGeoCheck?: GameGeoCheckPort;
  allowedThumbnailHosts: readonly string[];
};

export function createGamingDeps(
  drizzle: DrizzleService,
  events: EventBus,
  provider: GameAdapter,
  playEligibility: PlayEligibilityPort,
  walletCommands: WalletCommands,
  identityReader: IdentityReader,
  rgLimits?: RgLimitsPort,
  gameGeoCheck?: GameGeoCheckPort,
  allowedThumbnailHosts: readonly string[] = [],
): GamingDeps {
  return {
    drizzle,
    events,
    provider,
    playEligibility,
    walletCommands,
    identityReader,
    rgLimits,
    gameGeoCheck,
    allowedThumbnailHosts,
  };
}

export type GamesFindDeps = {
  drizzle: DrizzleService;
};

export type GameBulkDeps = {
  drizzle: DrizzleService;
  events: EventBus;
};

export type GameFavoriteDeps = {
  drizzle: DrizzleService;
};

export type GameTagDeps = {
  drizzle: DrizzleService;
  events: EventBus;
};

export type GameProviderDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  allowedLogoHosts: readonly string[];
};

export function createGameProviderDeps(
  drizzle: DrizzleService,
  events: EventBus,
  allowedLogoHosts: readonly string[] = [],
): GameProviderDeps {
  return { drizzle, events, allowedLogoHosts };
}

export type CategoryMembershipEvaluator = {
  evaluate(args: {
    categoryId: string;
    trigger: 'admin';
    actor: CatalogActor;
    authorizeRule?: GameCategoryRuleAuthorizer;
  }): Promise<unknown>;
};

export type RuleAuthorization = { authorizeRule?: GameCategoryRuleAuthorizer };

export type GameCategoryDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  jobQueue: JobQueueAdapter;
  sorts: GameSortDeps;
  rules: GameCategoryRuleDeps;
  membership: CategoryMembershipEvaluator;
};

export type GameCategoryMembershipDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  jobQueue: JobQueueAdapter;
  rules: GameCategoryRuleDeps;
};

export type GameSortRankingDeps = {
  drizzle: DrizzleService;
  sorts: GameSortDeps;
};

export type GameSortTriggerDeps = {
  drizzle: DrizzleService;
  jobQueue: JobQueueAdapter;
  catalog: GameSortCatalog;
};
