import { type AdminGuard, requireAdmin, getUserId } from '@openora/core/server';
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
        get: os.admin.turnover.get
          .use(requireAdmin(adminGuard, 'turnover', 'view'))
          .handler(async ({ input }) => {
            return turnoverSummaryForAdmin(turnover, input.userId);
          }),

        entries: os.admin.turnover.entries
          .use(requireAdmin(adminGuard, 'turnover', 'view'))
          .handler(async ({ input }) => {
            const { userId, ...page } = input;
            return listTurnoverEntriesForAdmin(turnover, userId, page);
          }),

        clear: os.admin.turnover.clear
          .use(requireAdmin(adminGuard, 'turnover', 'clear'))
          .handler(async ({ input, context }) => {
            const { userId: adminId, ip, userAgent } = context.admin;
            return clearTurnover(turnover, adminId, input, { ip, userAgent });
          }),
      },

      turnoverConfig: {
        get: os.admin.turnoverConfig.get
          .use(requireAdmin(adminGuard, 'turnover-config', 'view'))
          .handler(async () => {
            return getTurnoverConfig(turnover);
          }),

        update: os.admin.turnoverConfig.update
          .use(requireAdmin(adminGuard, 'turnover-config', 'update'))
          .handler(async ({ input, context }) => {
            const { userId: adminId, ip, userAgent } = context.admin;
            return updateTurnoverConfig(turnover, adminId, input, { ip, userAgent });
          }),
      },
    },
  };
}
