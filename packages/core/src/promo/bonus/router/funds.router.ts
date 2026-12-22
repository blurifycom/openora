import {
  type AdminGuard,
  createEventStreamGenerator,
  getUserId,
  requireAdmin,
} from '@openora/core/server';
import type { BonusBalanceUpdate } from '../contract/index.js';
import { listBonusBalances } from '../service/grant/list-grants.js';
import { readPlayerFunds } from '../service/funds/read-player-funds.js';
import { bonusBalanceChannel } from '../service/shared/bonus-balance-channel.js';
import type { BonusRouterOs, BonusRouterDeps } from './shared.js';

export function fundsAdminRouter(
  os: BonusRouterOs,
  { funds }: BonusRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    funds: os.admin.players.funds
      .use(requireAdmin(adminGuard, 'transaction', 'view'))
      .handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'bonus', 'view');
        return readPlayerFunds(funds, input.userId);
      }),
  };
}

export function balanceRouter(os: BonusRouterOs, { grants, realtime }: BonusRouterDeps) {
  return {
    get: os.balance.get.handler(({ input, context }) =>
      listBonusBalances(grants, getUserId(context), input.currency),
    ),

    stream: os.balance.stream.handler(({ context, signal }) =>
      createEventStreamGenerator(
        (push) =>
          realtime.subscribe<BonusBalanceUpdate>(bonusBalanceChannel(getUserId(context)), push),
        { signal },
      ),
    ),
  };
}
