import { type RateLimiterAdapter, type RateLimitKey } from '@openora/core/contracts';
import { implementContract } from '@openora/core/server';
import { gamificationContract } from '../contract/index.js';
import type {
  RankAdminDeps,
  RankDeps,
  StreakAdminDeps,
  StreakServiceDeps,
  StreakPayoutDeps,
  RaceDeps,
  RaceAdminDeps,
  RankChallengeDeps,
  RankChallengeAdminDeps,
  RakebackClaimDeps,
  RankRewardClaimDeps,
  RakebackAdminDeps,
} from '../service/shared/deps.js';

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
