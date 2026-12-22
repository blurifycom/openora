import { getUserId, mapErrors } from '@openora/core/server';
import { getStreakConfig } from '../service/streak/get-streak-config.js';
import { setStreakConfig } from '../service/streak/set-streak-config.js';
import {
  StreakConfigNotSetError,
  StreakMilestoneNotClaimableError,
} from '../service/streak/streak.errors.js';
import { getPlayerStreak } from '../service/streak/get-player-streak.js';
import { getStreakLeaderboard } from '../service/streak/get-streak-leaderboard.js';
import { claimStreakMilestone } from '../service/streak/claim-streak-milestone.js';
import { PayoutRateUnavailableError } from '../service/shared/shared.errors.js';
import { type AdminGuard } from '@openora/core/server';
import { type GamificationOs, type GamificationRouterDeps } from './shared.js';

export function streakRouter(
  os: GamificationOs,
  { streaks, streakPayouts }: GamificationRouterDeps,
) {
  return {
    get: os.streaks.get.handler(({ context }) => getPlayerStreak(streaks, getUserId(context))),

    claim: os.streaks.claim.handler(async ({ input, context }) => {
      const claimed = await mapErrors(
        {
          NOT_FOUND: StreakMilestoneNotClaimableError,
          SERVICE_UNAVAILABLE: PayoutRateUnavailableError,
        },
        () => claimStreakMilestone(streakPayouts, getUserId(context), input.milestoneGrantId),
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
      get: os.admin.streaks.config.get.handler(async ({ context }) => {
        await adminGuard.assert(context, 'bonus', 'view');
        return mapErrors({ NOT_FOUND: StreakConfigNotSetError }, () =>
          getStreakConfig(streakAdmin),
        );
      }),

      set: os.admin.streaks.config.set.handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = await adminGuard.assert(context, 'bonus', 'update');
        return setStreakConfig(streakAdmin, userId, input, { ip, userAgent });
      }),
    },
  };
}
