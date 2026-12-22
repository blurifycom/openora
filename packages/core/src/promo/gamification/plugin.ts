import {
  IDENTITY_READER,
  JOB_QUEUE,
  PLAYER_RANK_READER,
  RATE_LIMITER,
} from '@openora/core/contracts';
import {
  ADMIN_GUARD,
  DRIZZLE,
  optionalPort,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import { createGamificationRouter } from './router/index.js';
import { scheduleRacePayouts, wireRace } from './wiring/race.js';
import {
  scheduleRakebackSweeps,
  wireExitAutoPayout,
  wireRakebackAutoPayout,
  wireRakebackLiabilityTool,
  wireRakebackSweeps,
} from './wiring/rakeback.js';
import { scheduleRankChallengePayouts, wireRankChallenge } from './wiring/rank-challenge.js';
import {
  createPlayerRankReader,
  scheduleRankHousekeeping,
  scheduleRankPayouts,
  wireRankPayouts,
  wireRankRewardAutoPayout,
} from './wiring/rank.js';
import { promoConfig } from './wiring/shared.js';
import { scheduleStreaks, wireStreak } from './wiring/streak.js';
import { provideWagerTracking } from './wiring/wager-tracking.js';

export default {
  id: 'gamification',
  dependsOn: ['exchange-rate', 'audit'],
  requiresPorts: [IDENTITY_READER],
  register(ctx) {
    wireRakebackLiabilityTool(ctx);
    ctx.provide(PLAYER_RANK_READER, (c) => createPlayerRankReader(c.get(DRIZZLE)));
    provideWagerTracking(ctx);

    const rakeback = wireRakebackAutoPayout(ctx);
    const rankRewards = wireRankRewardAutoPayout(ctx);
    wireRakebackSweeps(ctx, rakeback.claims, rankRewards.claims);
    const ranks = wireRankPayouts(ctx);
    const streak = wireStreak(ctx);
    const exitAutoPayout = wireExitAutoPayout(ctx);
    const race = wireRace(ctx);
    const rankChallenge = wireRankChallenge(ctx);

    ctx.routers.add('promo-gamification', (c, options) => {
      const deps = {
        ...ranks.bind(c),
        ...streak.bind(c),
        ...race.bind(c),
        ...rankChallenge.bind(c),
        ...rakeback.bind(c),
        ...rankRewards.bind(c),
      };
      const jobs = c.get(JOB_QUEUE);
      streak.bindJobs(jobs);
      exitAutoPayout.bindJobs(jobs);
      if (options?.mounted !== false) {
        const schedule = promoConfig(c);
        scheduleRankPayouts(jobs, schedule);
        scheduleStreaks(jobs, schedule);
        scheduleRacePayouts(jobs);
        scheduleRankChallengePayouts(jobs);
        scheduleRankHousekeeping(jobs);
        scheduleRakebackSweeps(jobs);
      }

      return createGamificationRouter({
        ...deps,
        rateLimiter: optionalPort(c, RATE_LIMITER),
        adminGuard: c.get(ADMIN_GUARD),
      });
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
