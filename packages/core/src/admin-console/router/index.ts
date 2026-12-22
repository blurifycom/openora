import { implementContract, requireAdmin, type AdminGuard } from '@openora/core/server';
import type { AuditWritePort } from '@openora/core/contracts';
import { backofficeContract } from '../contract/index.js';
import {
  getBackofficeStats,
  getPlayerActivity,
  type BackofficeDeps,
} from '../service/get-stats.service.js';
import { getUser, listUsers, updateUser } from '../service/admin-users.service.js';
import { getTransaction, listTransactions } from '../service/admin-transactions.service.js';
import {
  getGamePerformance,
  getGamePerformanceTrend,
} from '../service/game-performance.service.js';

export function createBackofficeRouter(
  deps: BackofficeDeps,
  adminGuard: AdminGuard,
  audit: AuditWritePort,
) {
  const os = implementContract(backofficeContract);

  return os.router({
    getStats: os.getStats
      .use(requireAdmin(adminGuard, 'report', 'view'))
      .handler(() => getBackofficeStats(deps)),

    listUsers: os.listUsers.use(requireAdmin(adminGuard, 'player', 'view')).handler(({ input }) =>
      listUsers(deps, {
        page: input.page,
        limit: input.limit,
        search: input.search,
        staffOnly: input.staffOnly,
        role: input.role,
        status: input.status,
        twoFactorEnabled: input.twoFactorEnabled,
        sortBy: input.sortBy,
        sortOrder: input.sortOrder,
      }),
    ),

    getUser: os.getUser
      .use(requireAdmin(adminGuard, 'player', 'view'))
      .handler(({ input }) => getUser(deps, input.userId)),

    updateUser: os.updateUser
      .use(requireAdmin(adminGuard, 'player', 'update'))
      .handler(async ({ input, context }) => {
        const { userId: adminId, ip, userAgent } = context.admin;
        const before = await getUser(deps, input.userId);
        if (before.role !== 'player' || input.role !== undefined) {
          await adminGuard.assertSuperAdmin(context);
        }
        const updated = await updateUser(
          deps,
          { userId: input.userId, isActive: input.isActive, role: input.role },
          adminId,
          { ip, userAgent },
        );
        await audit.record({
          actorId: adminId,
          actorType: 'admin',
          action: 'admin.user.updated',
          resourceType: 'user',
          resourceId: input.userId,
          before: { isActive: before.isActive, role: before.role },
          after: { isActive: updated.isActive, role: updated.role },
          ip,
          userAgent,
        });
        return updated;
      }),

    listTransactions: os.listTransactions
      .use(requireAdmin(adminGuard, 'transaction', 'view'))
      .handler(({ input }) => listTransactions(deps, input)),

    getTransaction: os.getTransaction
      .use(requireAdmin(adminGuard, 'transaction', 'view'))
      .handler(({ input }) => getTransaction(deps, input.id)),

    getGamePerformance: os.getGamePerformance
      .use(requireAdmin(adminGuard, 'report', 'view'))
      .handler(({ input }) => getGamePerformance(deps, input)),

    getGamePerformanceTrend: os.getGamePerformanceTrend
      .use(requireAdmin(adminGuard, 'report', 'view'))
      .handler(({ input }) => getGamePerformanceTrend(deps, input)),

    getPlayerActivity: os.getPlayerActivity
      .use(requireAdmin(adminGuard, 'report', 'view'))
      .handler(({ input }) => getPlayerActivity(deps, input)),
  });
}
