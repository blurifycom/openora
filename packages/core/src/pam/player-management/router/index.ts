import { implement } from '@orpc/server';
import {
  AdminGuard,
  mapErrors,
  getUserId,
  STAFF_ALLOWED,
  type OssContext,
} from '@openora/core/server';
import type { AuditWritePort } from '@openora/core/contracts';
import { playerContract } from '../contract/index.js';
import { UsernameBlockedError } from '../../shared/username.js';
import { PlayerService, PlayerNotFoundError } from '../service/player.service.js';
import {
  AccountManagerIneligibleError,
  AccountManagerService,
} from '../service/account-manager.service.js';

export function createPlayerRouter({
  player,
  accountManagers,
  adminGuard,
  audit,
}: {
  player: PlayerService;
  accountManagers: AccountManagerService;
  adminGuard: AdminGuard;
  audit: AuditWritePort;
}) {
  const os = implement(playerContract).$context<OssContext>();

  return os.router({
    list: os.list.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return player.list(input);
    }),

    get: os.get.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () => player.get(input.playerId));
    }),

    getByUserId: os.getByUserId.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () => player.getByUserId(input.userId));
    }),

    update: os.update.handler(async ({ input, context }) => {
      const { userId: adminId } = await adminGuard.assert(context, 'player', 'update');
      return mapErrors(
        { NOT_FOUND: PlayerNotFoundError, BAD_REQUEST: UsernameBlockedError },
        async () => {
          const before = await player.get(input.playerId);
          const updated = await player.update(
            input.playerId,
            {
              username: input.username,
              status: input.status,
              level: input.level,
            },
            adminId,
          );
          await audit.record({
            actorId: adminId,
            actorType: 'admin',
            action: 'admin.player.updated',
            resourceType: 'player',
            resourceId: input.playerId,
            before: {
              username: before.username,
              status: before.status,
              level: before.level,
            },
            after: {
              username: updated.username,
              status: updated.status,
              level: updated.level,
            },
          });
          return updated;
        },
      );
    }),

    remove: os.remove.handler(async ({ input, context }) => {
      const { userId: adminId } = await adminGuard.assert(context, 'player', 'ban');
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, async () => {
        const before = await player.get(input.playerId);
        const result = await player.remove(input.playerId, adminId);
        await audit.record({
          actorId: adminId,
          actorType: 'admin',
          action: 'admin.player.removed',
          resourceType: 'player',
          resourceId: input.playerId,
          before: { status: before.status },
          after: { status: 'closed' },
        });
        return result;
      });
    }),

    setAccountManager: os.setAccountManager.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player', 'update');
      return mapErrors(
        { NOT_FOUND: PlayerNotFoundError, UNPROCESSABLE_CONTENT: AccountManagerIneligibleError },
        () => accountManagers.set(input.playerId, input.accountManagerId, caller),
      );
    }),

    accountManagerCandidates: os.accountManagerCandidates.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return accountManagers.candidates(input.search, input.limit);
    }),

    assignedAccountManagers: os.assignedAccountManagers.handler(async ({ context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return accountManagers.assigned();
    }),

    registrationsOverTime: os.registrationsOverTime.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'analytics', 'view');
      return player.registrationsOverTime(input.days ?? 30);
    }),

    summary: os.summary.handler(async ({ context }) => {
      await adminGuard.assert(context, 'analytics', 'view');
      return player.summary();
    }),

    playerSearch: os.playerSearch.handler(({ input, context }) => {
      const viewerId = getUserId(context);
      return player.searchPlayers({ ...input, viewerId });
    }),

    playerProfile: os.playerProfile.handler(({ input, context }) => {
      const viewerId = getUserId(context, STAFF_ALLOWED);
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () =>
        player.getPlayerProfile(input.userId, viewerId),
      );
    }),
  });
}
