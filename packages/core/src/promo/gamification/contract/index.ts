import { RANK_PERIODIC_REWARD_KINDS, RANK_PERIODIC_REWARD_STATUSES } from '@openora/core/contracts';
import { rankContract, rankAdminContract } from './rank.js';
import { streakContract, streakAdminContract } from './streak.js';
import { raceContract, raceAdminContract } from './race.js';
import { rankChallengeContract, rankChallengeAdminContract } from './rank-challenge.js';
import { rakebackContract, rakebackAdminContract } from './rakeback.js';

export { RANK_PERIODIC_REWARD_KINDS, RANK_PERIODIC_REWARD_STATUSES };
export * from './agent-tools.js';
export * from './rank.js';
export * from './streak.js';
export * from './race.js';
export * from './rank-challenge.js';
export * from './rakeback.js';

export const gamificationContract = {
  ranks: rankContract,
  streaks: streakContract,
  races: raceContract,
  rankChallenge: rankChallengeContract,
  rakeback: rakebackContract,
  admin: {
    rakeback: rakebackAdminContract,
    streaks: streakAdminContract,
    ranks: rankAdminContract,
    races: raceAdminContract,
    rankChallenge: rankChallengeAdminContract,
  },
};
