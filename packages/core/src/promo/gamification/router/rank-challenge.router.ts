import { getUserId, mapErrors } from '@openora/core/server';
import { getPlayerRankChallenge } from '../service/rank-challenge/get-player-rank-challenge.js';
import { getRankChallengeLadder } from '../service/rank-challenge/get-rank-challenge-ladder.js';
import {
  RankChallengeLadderCurrencyHeldError,
  RankChallengeLadderTierClaimedError,
  RankChallengeLadderVersionConflictError,
} from '../service/rank-challenge/rank-challenge.errors.js';
import { getAdminRankChallengeLadder } from '../service/rank-challenge/get-admin-rank-challenge-ladder.js';
import { setRankChallengeLadder } from '../service/rank-challenge/set-rank-challenge-ladder.js';
import { listRankChallengeClaims } from '../service/rank-challenge/list-rank-challenge-claims.js';
import { listRankChallengeFulfilmentQueue } from '../service/rank-challenge/list-rank-challenge-fulfilment-queue.js';
import { markRankChallengeFulfilled } from '../service/rank-challenge/mark-rank-challenge-fulfilled.js';
import { type AdminGuard } from '@openora/core/server';
import { type GamificationOs, type GamificationRouterDeps } from './shared.js';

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
      get: os.admin.rankChallenge.config.get.handler(async ({ context }) => {
        await adminGuard.assert(context, 'bonus', 'view');
        return getAdminRankChallengeLadder(rankChallengeAdmin);
      }),

      set: os.admin.rankChallenge.config.set.handler(async ({ input, context }) => {
        const { userId } = await adminGuard.assert(context, 'bonus', 'update');
        return mapErrors(
          {
            CONFLICT: [
              RankChallengeLadderCurrencyHeldError,
              RankChallengeLadderTierClaimedError,
              RankChallengeLadderVersionConflictError,
            ],
          },
          () => setRankChallengeLadder(rankChallengeAdmin, userId, input),
        );
      }),
    },

    claims: {
      list: os.admin.rankChallenge.claims.list.handler(async ({ context }) => {
        await adminGuard.assert(context, 'bonus', 'view');
        return listRankChallengeClaims(rankChallengeAdmin);
      }),
    },

    fulfilment: {
      list: os.admin.rankChallenge.fulfilment.list.handler(async ({ context }) => {
        await adminGuard.assert(context, 'bonus', 'view');
        return listRankChallengeFulfilmentQueue(rankChallengeAdmin);
      }),

      markFulfilled: os.admin.rankChallenge.fulfilment.markFulfilled.handler(
        async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context, 'bonus', 'update');
          return markRankChallengeFulfilled(rankChallengeAdmin, userId, input.tierId, input.note);
        },
      ),
    },
  };
}
