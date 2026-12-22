import { MINUTE_MS, RATE_LIMIT_KEYS, makeRateLimitKey } from '@openora/core/contracts';
import {
  RankRewardClaimRestrictedError,
  RankRewardIdempotencyKeyReusedError,
} from '../service/rank/rank.errors.js';
import { getAdminRankLadder } from '../service/rank/get-admin-rank-ladder.js';
import { setRankLadder } from '../service/rank/set-rank-ladder.js';
import { getRankConfig } from '../service/rank/get-rank-config.js';
import { setRankConfig } from '../service/rank/set-rank-config.js';
import { getRankLadder } from '../service/rank/get-rank-ladder.js';
import { getPlayerRank } from '../service/rank/get-player-rank.js';
import { lookupRanks } from '../service/rank/lookup-ranks.js';
import { countPlayersPerTier } from '../service/rank/count-players-per-tier.js';
import { listRankRewards } from '../service/rank/list-rank-rewards.js';
import { claimRankReward } from '../service/rank/claim-rank-reward.js';
import { listRankRewardsForAdmin } from '../service/rank/list-rank-rewards-for-admin.js';
import {
  assertRateLimit,
  getUserId,
  mapErrors,
  type AdminGuard,
  requireAdmin,
} from '@openora/core/server';
import type { GamificationOs, GamificationRouterDeps } from './shared.js';

const RANK_REWARD_CLAIM_RATE_LIMIT = { limit: 10, windowMs: MINUTE_MS } as const;

export function rankRouter(
  os: GamificationOs,
  { ranks, rankRewards, rateLimiter }: GamificationRouterDeps,
) {
  return {
    ladder: os.ranks.ladder.handler(() => getRankLadder(ranks)),

    get: os.ranks.get.handler(({ context }) => getPlayerRank(ranks, getUserId(context))),

    lookup: os.ranks.lookup.handler(({ input }) => lookupRanks(ranks, [...new Set(input.userIds)])),

    players: os.ranks.players.handler(() => countPlayersPerTier(ranks)),

    rewards: os.ranks.rewards.handler(({ context }) =>
      listRankRewards(rankRewards, getUserId(context)),
    ),

    claimReward: os.ranks.claimReward.handler(async ({ input, context }) => {
      const userId = getUserId(context);
      await assertRateLimit(
        rateLimiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.RANK_REWARD_CLAIM, userId),
        RANK_REWARD_CLAIM_RATE_LIMIT,
      );
      return mapErrors(
        {
          FORBIDDEN: RankRewardClaimRestrictedError,
          CONFLICT: RankRewardIdempotencyKeyReusedError,
        },
        () => claimRankReward(rankRewards, userId, input.rewardId, input.idempotencyKey),
      );
    }),
  };
}

export function rankAdminRouter(
  os: GamificationOs,
  { admin, rankRewards }: GamificationRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    get: os.admin.ranks.get
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(() => getAdminRankLadder(admin)),

    rewards: os.admin.ranks.rewards
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(({ input }) => listRankRewardsForAdmin(rankRewards, input)),

    set: os.admin.ranks.set
      .use(requireAdmin(adminGuard, 'bonus', 'update'))
      .handler(({ input, context: { admin: caller } }) =>
        setRankLadder(admin, caller.userId, input),
      ),

    config: {
      get: os.admin.ranks.config.get
        .use(requireAdmin(adminGuard, 'bonus', 'view'))
        .handler(() => getRankConfig(admin)),

      set: os.admin.ranks.config.set
        .use(requireAdmin(adminGuard, 'bonus', 'update'))
        .handler(({ input, context: { admin: caller } }) =>
          setRankConfig(admin, caller.userId, input),
        ),
    },
  };
}
