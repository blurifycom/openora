import { type AdminGuard } from '@openora/core/server';
import { getUserId, mapErrors } from '@openora/core/server';
import {
  SportsbookAlignProviderError,
  SportsbookAlignRefusedError,
  SportsbookBetChangedError,
  SportsbookBetNotFoundError,
} from '../service/bet/bet.errors.js';
import { canLookUpProvider } from '../service/bet/can-look-up-provider.js';
import { alignSportsbookBet } from '../service/bet/align-sportsbook-bet.js';
import { getOwnBetByTransaction } from '../service/bet/get-own-bet-by-transaction.js';
import { listOwnBets } from '../service/bet/list-own-bets.js';
import { getOwnBet } from '../service/bet/get-own-bet.js';
import { listBetsForAdmin } from '../service/bet/list-bets-for-admin.js';
import { getBetForAdmin } from '../service/bet/get-bet-for-admin.js';
import { summarizePlayerBets } from '../service/bet/summarize-player-bets.js';
import { SportsbookPlayerNotFoundError } from '../service/shared/shared.errors.js';
import { SportsbookProviderUnavailableError } from '../service/session/session.errors.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function betRouter(
  os: SportsbookOs,
  { align, bets }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    getBetByTransaction: os.getBetByTransaction.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: SportsbookBetNotFoundError }, () =>
        getOwnBetByTransaction(bets, getUserId(context), input.transactionId),
      ),
    ),

    listBets: os.listBets.handler(({ input, context }) =>
      listOwnBets(bets, getUserId(context), input),
    ),

    getBet: os.getBet.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: SportsbookBetNotFoundError }, () =>
        getOwnBet(bets, getUserId(context), input.id),
      ),
    ),

    adminListBets: os.adminListBets.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      return listBetsForAdmin(bets, input);
    }),

    adminGetBet: os.adminGetBet.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      const bet = await mapErrors({ NOT_FOUND: SportsbookBetNotFoundError }, () =>
        getBetForAdmin(bets, input.id),
      );
      return { ...bet, providerStatusLookup: canLookUpProvider(align, bet.provider) };
    }),

    alignBet: os.alignBet.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'configure');
      await adminGuard.assert(context, 'transaction', 'refund');
      return mapErrors(
        {
          NOT_FOUND: SportsbookBetNotFoundError,
          CONFLICT: [
            SportsbookAlignProviderError,
            SportsbookAlignRefusedError,
            SportsbookBetChangedError,
          ],
          SERVICE_UNAVAILABLE: SportsbookProviderUnavailableError,
        },
        () => alignSportsbookBet(align, input.id, actor),
      );
    }),

    playerSummary: os.playerSummary.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      return mapErrors({ NOT_FOUND: SportsbookPlayerNotFoundError }, () =>
        summarizePlayerBets(bets, input),
      );
    }),
  };
}
