import { implement } from '@orpc/server';
import { AdminGuard, mapErrors, type OssContext } from '@openora/core/server';
import type { AuditWritePort } from '@openora/core/contracts';
import { backofficeContract } from '../contract/index.js';
import {
  GameNotFoundError,
  GamePerformanceTrendRangeError,
  LastActiveSuperAdminError,
  SelfAccountLockoutError,
  TransactionNotFoundError,
  UserNotFoundError,
} from '../service/backoffice.errors.js';
import {
  getBackofficeStats,
  getPlayerActivity,
  type BackofficeDeps,
} from '../service/get-stats.service.js';
import { listUsers, getUser, updateUser } from '../service/admin-users.service.js';
import { listTransactions, getTransaction } from '../service/admin-transactions.service.js';
import {
  getGamePerformance,
  getGamePerformanceTrend,
} from '../service/game-performance.service.js';

export function createBackofficeRouter(
  backofficeService: BackofficeDeps,
  adminGuard: AdminGuard,
  audit: AuditWritePort,
) {
  const os = implement(backofficeContract).$context<OssContext>();

  return os.router({
    getStats: os.getStats.handler(async ({ context }) => {
      await adminGuard.assert(context, 'report', 'view');
      return getBackofficeStats(backofficeService);
    }),

    listUsers: os.listUsers.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return listUsers(backofficeService, {
        page: input.page,
        limit: input.limit,
        search: input.search,
        staffOnly: input.staffOnly,
        role: input.role,
        status: input.status,
        twoFactorEnabled: input.twoFactorEnabled,
        sortBy: input.sortBy,
        sortOrder: input.sortOrder,
      });
    }),

    getUser: os.getUser.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
        getUser(backofficeService, input.userId),
      );
    }),

    updateUser: os.updateUser.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player', 'update');
      const before = await mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
        getUser(backofficeService, input.userId),
      );
      if (before.role !== 'player' || input.role !== undefined) {
        await adminGuard.assertSuperAdmin(context);
      }
      const updated = await mapErrors(
        {
          NOT_FOUND: UserNotFoundError,
          CONFLICT: [SelfAccountLockoutError, LastActiveSuperAdminError],
        },
        () =>
          updateUser(
            backofficeService,
            input.userId,
            { isActive: input.isActive, role: input.role },
            caller.userId,
            { ip: caller.ip, userAgent: caller.userAgent },
          ),
      );
      await audit.record({
        actorId: caller.userId,
        actorType: 'admin',
        action: 'admin.user.updated',
        resourceType: 'user',
        resourceId: input.userId,
        before: { isActive: before.isActive, role: before.role },
        after: { isActive: updated.isActive, role: updated.role },
        ip: caller.ip,
        userAgent: caller.userAgent,
      });
      return updated;
    }),

    listTransactions: os.listTransactions.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'view');
      return listTransactions(backofficeService, input);
    }),

    getTransaction: os.getTransaction.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'view');
      return mapErrors({ NOT_FOUND: TransactionNotFoundError }, () =>
        getTransaction(backofficeService, input.id),
      );
    }),

    getGamePerformance: os.getGamePerformance.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'report', 'view');
      return getGamePerformance(backofficeService, input);
    }),

    getGamePerformanceTrend: os.getGamePerformanceTrend.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'report', 'view');
      return mapErrors(
        { NOT_FOUND: GameNotFoundError, BAD_REQUEST: GamePerformanceTrendRangeError },
        () => getGamePerformanceTrend(backofficeService, input),
      );
    }),

    getPlayerActivity: os.getPlayerActivity.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'report', 'view');
      return getPlayerActivity(backofficeService, input);
    }),
  });
}
