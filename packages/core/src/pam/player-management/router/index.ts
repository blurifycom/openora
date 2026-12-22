import {
  getUserId,
  implementContract,
  mapErrors,
  requireAdmin,
  STAFF_ALLOWED,
} from '@openora/core/server';
import type { AdminGuard } from '@openora/core/server';
import type { AuditWritePort } from '@openora/core/contracts';
import { playerContract } from '../contract/index.js';
import { PlayerNotFoundError } from '../service/player-management.errors.js';
import { getPlayer, getPlayerByUserId, listPlayers } from '../service/list-players.service.js';
import type { PlayerDeps } from '../service/list-players.service.js';
import { removePlayer, updatePlayer } from '../service/update-player.service.js';
import {
  getPlayerCounts,
  getPlayerRegistrationsOverTime,
} from '../service/player-stats.service.js';
import { getPlayerProfile, searchPlayers } from '../service/player-profile.service.js';
import {
  listAccountManagerCandidates,
  listAssignedAccountManagers,
  setAccountManager,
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
  const os = implementContract(playerContract).use(({ next }) =>
    mapErrors({ NOT_FOUND: PlayerNotFoundError }, async () => next()),
  );

  return os.router({
    list: os.list
      .use(requireAdmin(adminGuard, 'player', 'view'))
      .handler(({ input }) => listPlayers(player, input)),

    get: os.get
      .use(requireAdmin(adminGuard, 'player', 'view'))
      .handler(({ input }) => getPlayer(player, input.playerId)),

    getByUserId: os.getByUserId
      .use(requireAdmin(adminGuard, 'player', 'view'))
      .handler(({ input }) => getPlayerByUserId(player, input.userId)),

    update: os.update
      .use(requireAdmin(adminGuard, 'player', 'update'))
      .handler(({ input, context }) =>
        updatePlayer(
          { ...player, audit },
          input.playerId,
          { username: input.username, status: input.status, level: input.level },
          context.admin.userId,
        ),
      ),

    remove: os.remove
      .use(requireAdmin(adminGuard, 'player', 'ban'))
      .handler(({ input, context }) =>
        removePlayer({ ...player, audit }, input.playerId, context.admin.userId),
      ),

    setAccountManager: os.setAccountManager
      .use(requireAdmin(adminGuard, 'player', 'update'))
      .handler(({ input, context }) =>
        setAccountManager(accountManagers, input.playerId, input.accountManagerId, context.admin),
      ),

    accountManagerCandidates: os.accountManagerCandidates
      .use(requireAdmin(adminGuard, 'player', 'view'))
      .handler(({ input }) =>
        listAccountManagerCandidates(accountManagers, input.search, input.limit),
      ),

    assignedAccountManagers: os.assignedAccountManagers
      .use(requireAdmin(adminGuard, 'player', 'view'))
      .handler(() => listAssignedAccountManagers(accountManagers)),

    registrationsOverTime: os.registrationsOverTime
      .use(requireAdmin(adminGuard, 'analytics', 'view'))
      .handler(({ input }) => getPlayerRegistrationsOverTime(player, input.days ?? 30)),

    summary: os.summary
      .use(requireAdmin(adminGuard, 'analytics', 'view'))
      .handler(() => getPlayerCounts(player)),

    playerSearch: os.playerSearch.handler(({ input, context }) =>
      searchPlayers(player, { ...input, viewerId: getUserId(context) }),
    ),

    playerProfile: os.playerProfile.handler(({ input, context }) =>
      getPlayerProfile(player, input.userId, getUserId(context, STAFF_ALLOWED)),
    ),
  });
}
