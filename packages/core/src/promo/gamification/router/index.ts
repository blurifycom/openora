import type { AdminGuard } from '@openora/core/server';
import { rankRouter, rankAdminRouter } from './rank.router.js';
import { streakRouter, streakAdminRouter } from './streak.router.js';
import { raceRouter, raceAdminRouter } from './race.router.js';
import { rankChallengeRouter, rankChallengeAdminRouter } from './rank-challenge.router.js';
import { rakebackRouter, rakebackAdminRouter } from './rakeback.router.js';
import { implementGamificationContract, type GamificationRouterDeps } from './shared.js';

export function createGamificationRouter({
  adminGuard,
  ...deps
}: GamificationRouterDeps & { adminGuard: AdminGuard }) {
  const os = implementGamificationContract();

  return os.router({
    ranks: rankRouter(os, deps),
    streaks: streakRouter(os, deps),
    races: raceRouter(os, deps),
    rankChallenge: rankChallengeRouter(os, deps),
    rakeback: rakebackRouter(os, deps),
    admin: {
      rakeback: rakebackAdminRouter(os, deps, adminGuard),
      streaks: streakAdminRouter(os, deps, adminGuard),
      ranks: rankAdminRouter(os, deps, adminGuard),
      races: raceAdminRouter(os, deps, adminGuard),
      rankChallenge: rankChallengeAdminRouter(os, deps, adminGuard),
    },
  });
}
