import { getUserId, mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { alignSportsbookBet } from '../service/bet/align-sportsbook-bet.js';
import { SportsbookAlignRefusedError } from '../service/bet/bet.errors.js';
import { canLookUpProvider } from '../service/bet/can-look-up-provider.js';
import { getBetForAdmin } from '../service/bet/get-bet-for-admin.js';
import { getOwnBetByTransaction } from '../service/bet/get-own-bet-by-transaction.js';
import { getOwnBet } from '../service/bet/get-own-bet.js';
import { listBetsForAdmin } from '../service/bet/list-bets-for-admin.js';
import { listOwnBets } from '../service/bet/list-own-bets.js';
import { summarizePlayerBets } from '../service/bet/summarize-player-bets.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function betRouter(
  os: SportsbookOs,
  { align, bets }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'sportsbook', 'view');
  const canConfigure = requireAdmin(adminGuard, 'sportsbook', 'configure');

  return {
    getBetByTransaction: os.getBetByTransaction.handler(({ input, context }) =>
      getOwnBetByTransaction(bets, getUserId(context), input.transactionId),
    ),

    listBets: os.listBets.handler(({ input, context }) =>
      listOwnBets(bets, getUserId(context), input),
    ),

    getBet: os.getBet.handler(({ input, context }) =>
      getOwnBet(bets, getUserId(context), input.id),
    ),

    adminListBets: os.adminListBets
      .use(canView)
      .handler(({ input }) => listBetsForAdmin(bets, input)),

    adminGetBet: os.adminGetBet.use(canView).handler(async ({ input }) => {
      const bet = await getBetForAdmin(bets, input.id);
      return { ...bet, providerStatusLookup: canLookUpProvider(align, bet.provider) };
    }),

    alignBet: os.alignBet.use(canConfigure).handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'refund');
      return mapErrors({ CONFLICT: SportsbookAlignRefusedError }, () =>
        alignSportsbookBet(align, input.id, context.admin),
      );
    }),

    playerSummary: os.playerSummary
      .use(canView)
      .handler(({ input }) => summarizePlayerBets(bets, input)),
  };
}
