import { getUserId, mapErrors } from '@openora/core/server';
import {
  GamingUnknownGameError,
  MaxBetExceededError,
  RgLimitExceededError,
  LedgerProjectionStaleError,
} from '@openora/core/contracts';
import {
  GameLaunchRefusedError,
  GameRoundNotFoundError,
  RgRestrictedError,
  InsufficientBalanceError,
  GameGeoRestrictedError,
} from '../service/round/round.errors.js';
import { startRound } from '../service/round/start-round.js';
import { endRound } from '../service/round/end-round.js';
import { getUserRounds } from '../service/round/get-user-rounds.js';
import { type GamingOs, type GamingRouterDeps } from './shared.js';

export function roundRouter(os: GamingOs, { gaming }: GamingRouterDeps) {
  return {
    startRound: os.startRound.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: GamingUnknownGameError,
          CONFLICT: [
            RgRestrictedError,
            RgLimitExceededError,
            GameGeoRestrictedError,
            GameLaunchRefusedError,
          ],
          BAD_REQUEST: [InsufficientBalanceError, MaxBetExceededError],
          SERVICE_UNAVAILABLE: LedgerProjectionStaleError,
        },
        () =>
          startRound(gaming, {
            userId: getUserId(context),
            gameId: input.gameId,
            currency: input.currency,
            betAmount: input.betAmount,
            ipAddress: context.clientMeta.ip,
          }),
      ),
    ),

    endRound: os.endRound.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: GameRoundNotFoundError }, () =>
        endRound(gaming, getUserId(context), input.roundId),
      ),
    ),

    listRounds: os.listRounds.handler(({ context }) => getUserRounds(gaming, getUserId(context))),
  };
}
