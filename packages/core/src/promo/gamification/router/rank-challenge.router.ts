import { getPlayerRankChallenge } from '../service/rank-challenge/get-player-rank-challenge.js';
import { getRankChallengeLadder } from '../service/rank-challenge/get-rank-challenge-ladder.js';
import { getAdminRankChallengeLadder } from '../service/rank-challenge/get-admin-rank-challenge-ladder.js';
import { setRankChallengeLadder } from '../service/rank-challenge/set-rank-challenge-ladder.js';
import { listRankChallengeClaims } from '../service/rank-challenge/list-rank-challenge-claims.js';
import { listRankChallengeFulfilmentQueue } from '../service/rank-challenge/list-rank-challenge-fulfilment-queue.js';
import { markRankChallengeFulfilled } from '../service/rank-challenge/mark-rank-challenge-fulfilled.js';
import { getUserId, type AdminGuard, requireAdmin } from '@openora/core/server';
import type { GamificationOs, GamificationRouterDeps } from './shared.js';

export function rankChallengeRouter(os: GamificationOs, { rankChallenge }: GamificationRouterDeps) {
  return {
    get: os.rankChallenge.get.handler(({ context }) =>
      getPlayerRankChallenge(rankChallenge, getUserId(context)),
    ),

    ladder: os.rankChallenge.ladder.handler(() => getRankChallengeLadder(rankChallenge)),
  };
}

export function rankChallengeAdminRouter(
  os: GamificationOs,
  { rankChallengeAdmin }: GamificationRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    config: {
      get: os.admin.rankChallenge.config.get
        .use(requireAdmin(adminGuard, 'bonus', 'view'))
        .handler(() => getAdminRankChallengeLadder(rankChallengeAdmin)),

      set: os.admin.rankChallenge.config.set
        .use(requireAdmin(adminGuard, 'bonus', 'update'))
        .handler(({ input, context: { admin: caller } }) =>
          setRankChallengeLadder(rankChallengeAdmin, caller.userId, input),
        ),
    },

    claims: {
      list: os.admin.rankChallenge.claims.list
        .use(requireAdmin(adminGuard, 'bonus', 'view'))
        .handler(() => listRankChallengeClaims(rankChallengeAdmin)),
    },

    fulfilment: {
      list: os.admin.rankChallenge.fulfilment.list
        .use(requireAdmin(adminGuard, 'bonus', 'view'))
        .handler(() => listRankChallengeFulfilmentQueue(rankChallengeAdmin)),

      markFulfilled: os.admin.rankChallenge.fulfilment.markFulfilled
        .use(requireAdmin(adminGuard, 'bonus', 'update'))
        .handler(({ input, context: { admin: caller } }) =>
          markRankChallengeFulfilled(rankChallengeAdmin, caller.userId, input.tierId, input.note),
        ),
    },
  };
}
