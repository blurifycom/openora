import type { RateLimiterAdapter, RateLimitKey } from '@openora/core/contracts';
import { implementContract } from '@openora/core/server';
import { gamificationContract } from '../contract/index.js';
import type { RankAdminDeps, RankDeps, RankRewardClaimDeps } from '../service/rank/rank.types.js';
import type {
  StreakAdminDeps,
  StreakServiceDeps,
  StreakPayoutDeps,
} from '../service/streak/streak.types.js';
import type { RaceDeps, RaceAdminDeps } from '../service/race/race.types.js';
import type {
  RankChallengeDeps,
  RankChallengeAdminDeps,
} from '../service/rank-challenge/rank-challenge.types.js';
import type { RakebackClaimDeps, RakebackAdminDeps } from '../service/rakeback/rakeback.types.js';

export type GamificationRouterDeps = {
  ranks: RankDeps;
  admin: RankAdminDeps;
  streaks: StreakServiceDeps;
  streakPayouts: StreakPayoutDeps;
  streakAdmin: StreakAdminDeps;
  races: RaceDeps;
  raceAdmin: RaceAdminDeps;
  rankChallenge: RankChallengeDeps;
  rankChallengeAdmin: RankChallengeAdminDeps;
  rakebackClaims: RakebackClaimDeps;
  rakebackAdmin: RakebackAdminDeps;
  rankRewards: RankRewardClaimDeps;
  rateLimiter: RateLimiterAdapter<RateLimitKey> | undefined;
};

export type GamificationOs = ReturnType<typeof implementGamificationContract>;

export function implementGamificationContract() {
  return implementContract(gamificationContract);
}
