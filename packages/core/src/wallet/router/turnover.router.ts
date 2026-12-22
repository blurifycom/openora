import { type AdminGuard } from '@openora/core/server';
import { getUserId } from '@openora/core/server';
import { turnoverSummary, turnoverSummaryForAdmin } from '../service/turnover/turnover-summary.js';
import {
  listTurnoverEntries,
  listTurnoverEntriesForAdmin,
} from '../service/turnover/list-turnover-entries.js';
import { clearTurnover } from '../service/turnover/clear-turnover.js';
import {
  getTurnoverConfig,
  updateTurnoverConfig,
} from '../service/turnover/get-turnover-config.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

export function turnoverRouter(
  os: WalletOs,
  { turnover }: WalletGroupDeps,
  adminGuard: AdminGuard,
) {
  return {
    turnover: {
      get: os.turnover.get.handler(({ context }) => turnoverSummary(turnover, getUserId(context))),

      entries: os.turnover.entries.handler(({ input, context }) =>
        listTurnoverEntries(turnover, getUserId(context), input),
      ),
    },

    admin: {
      turnover: {
        get: os.admin.turnover.get.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'turnover', 'view');
          return turnoverSummaryForAdmin(turnover, input.userId);
        }),

        entries: os.admin.turnover.entries.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'turnover', 'view');
          const { userId, ...page } = input;
          return listTurnoverEntriesForAdmin(turnover, userId, page);
        }),

        clear: os.admin.turnover.clear.handler(async ({ input, context }) => {
          const {
            userId: adminId,
            ip,
            userAgent,
          } = await adminGuard.assert(context, 'turnover', 'clear');
          return clearTurnover(turnover, adminId, input, { ip, userAgent });
        }),
      },

      turnoverConfig: {
        get: os.admin.turnoverConfig.get.handler(async ({ context }) => {
          await adminGuard.assert(context, 'turnover-config', 'view');
          return getTurnoverConfig(turnover);
        }),

        update: os.admin.turnoverConfig.update.handler(async ({ input, context }) => {
          const {
            userId: adminId,
            ip,
            userAgent,
          } = await adminGuard.assert(context, 'turnover-config', 'update');
          return updateTurnoverConfig(turnover, adminId, input, { ip, userAgent });
        }),
      },
    },
  };
}
