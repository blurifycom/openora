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
import {
  PlayerNotFoundError,
  AccountManagerIneligibleError,
} from '../service/player-management.errors.js';
import {
  listPlayers,
  getPlayer,
  getPlayerByUserId,
  type PlayerDeps,
} from '../service/list-players.service.js';
import { updatePlayer, removePlayer } from '../service/update-player.service.js';
import {
  getPlayerRegistrationsOverTime,
  getPlayerCounts,
} from '../service/player-stats.service.js';
import { searchPlayers, getPlayerProfile } from '../service/player-profile.service.js';
import {
  setAccountManager,
  listAccountManagerCandidates,
  listAssignedAccountManagers,
  type AccountManagerDeps,
} from '../service/account-manager.service.js';

export function createPlayerRouter({
  player,
  accountManagers,
  adminGuard,
  audit,
}: {
  player: PlayerDeps;
  accountManagers: AccountManagerDeps;
  adminGuard: AdminGuard;
  audit: AuditWritePort;
}) {
  const os = implement(playerContract).$context<OssContext>();

  return os.router({
    list: os.list.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return listPlayers(player, input);
    }),

    get: os.get.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () => getPlayer(player, input.playerId));
    }),

    getByUserId: os.getByUserId.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () =>
        getPlayerByUserId(player, input.userId),
      );
    }),

    update: os.update.handler(async ({ input, context }) => {
      const { userId: adminId } = await adminGuard.assert(context, 'player', 'update');
      return mapErrors(
        { NOT_FOUND: PlayerNotFoundError, BAD_REQUEST: UsernameBlockedError },
        async () => {
          const before = await getPlayer(player, input.playerId);
          const updated = await updatePlayer(
            player,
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
        const before = await getPlayer(player, input.playerId);
        const result = await removePlayer(player, input.playerId, adminId);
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
        () => setAccountManager(accountManagers, input.playerId, input.accountManagerId, caller),
      );
    }),

    accountManagerCandidates: os.accountManagerCandidates.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return listAccountManagerCandidates(accountManagers, input.search, input.limit);
    }),

    assignedAccountManagers: os.assignedAccountManagers.handler(async ({ context }) => {
      await adminGuard.assert(context, 'player', 'view');
      return listAssignedAccountManagers(accountManagers);
    }),

    registrationsOverTime: os.registrationsOverTime.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'analytics', 'view');
      return getPlayerRegistrationsOverTime(player, input.days ?? 30);
    }),

    summary: os.summary.handler(async ({ context }) => {
      await adminGuard.assert(context, 'analytics', 'view');
      return getPlayerCounts(player);
    }),

    playerSearch: os.playerSearch.handler(({ input, context }) => {
      const viewerId = getUserId(context);
      return searchPlayers(player, { ...input, viewerId });
    }),

    playerProfile: os.playerProfile.handler(({ input, context }) => {
      const viewerId = getUserId(context, STAFF_ALLOWED);
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () =>
        getPlayerProfile(player, input.userId, viewerId),
      );
    }),
  });
}
