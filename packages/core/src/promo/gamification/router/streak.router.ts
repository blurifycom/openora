import { getStreakConfig } from '../service/streak/get-streak-config.js';
import { setStreakConfig } from '../service/streak/set-streak-config.js';
import { getPlayerStreak } from '../service/streak/get-player-streak.js';
import { getStreakLeaderboard } from '../service/streak/get-streak-leaderboard.js';
import { claimStreakMilestone } from '../service/streak/claim-streak-milestone.js';
import { getUserId, type AdminGuard, requireAdmin } from '@openora/core/server';
import type { GamificationOs, GamificationRouterDeps } from './shared.js';

export function streakRouter(
  os: GamificationOs,
  { streaks, streakPayouts }: GamificationRouterDeps,
) {
  return {
    get: os.streaks.get.handler(({ context }) => getPlayerStreak(streaks, getUserId(context))),

    claim: os.streaks.claim.handler(async ({ input, context }) => {
      const claimed = await claimStreakMilestone(
        streakPayouts,
        getUserId(context),
        input.milestoneGrantId,
      );
      return { outcome: claimed.outcome };
    }),

    leaderboard: os.streaks.leaderboard.handler(({ context }) =>
      getStreakLeaderboard(streaks, getUserId(context)),
    ),
  };
}

export function streakAdminRouter(
  os: GamificationOs,
  { streakAdmin }: GamificationRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    config: {
      get: os.admin.streaks.config.get
        .use(requireAdmin(adminGuard, 'bonus', 'view'))
        .handler(() => getStreakConfig(streakAdmin)),

      set: os.admin.streaks.config.set
        .use(requireAdmin(adminGuard, 'bonus', 'update'))
        .handler(({ input, context: { admin: caller } }) =>
          setStreakConfig(streakAdmin, caller.userId, input, {
            ip: caller.ip,
            userAgent: caller.userAgent,
          }),
        ),
    },
  };
}
