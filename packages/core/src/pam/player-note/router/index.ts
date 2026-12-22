import {
  implementContract,
  requireAdmin,
  type AdminCaller,
  type AdminGuard,
} from '@openora/core/server';
import { playerNoteContract } from '../contract/index.js';
import {
  PlayerNoteOwnershipError,
  type PlayerNoteService,
} from '../service/player-note.service.js';

export function createPlayerNoteRouter(svc: PlayerNoteService, adminGuard: AdminGuard) {
  const os = implementContract(playerNoteContract);

  async function auditOwnershipDenial<T>(
    caller: AdminCaller,
    action: 'update' | 'delete',
    change: () => Promise<T>,
  ) {
    try {
      return await change();
    } catch (err) {
      if (err instanceof PlayerNoteOwnershipError) {
        adminGuard.reportDenied(caller, 'player-note', action);
      }
      throw err;
    }
  }

  return os.router({
    list: os.list.use(requireAdmin(adminGuard, 'player-note', 'view')).handler(({ input }) =>
      svc.list({
        playerId: input.playerId,
        page: input.page,
        limit: input.limit,
        sortBy: input.sortBy,
        sortOrder: input.sortOrder,
      }),
    ),

    create: os.create
      .use(requireAdmin(adminGuard, 'player-note', 'create'))
      .handler(({ input, context: { admin } }) =>
        svc.create(input, admin.userId, { ip: admin.ip, userAgent: admin.userAgent }),
      ),

    update: os.update
      .use(requireAdmin(adminGuard, 'player-note', 'update'))
      .handler(({ input, context: { admin } }) =>
        auditOwnershipDenial(admin, 'update', () =>
          svc.update(input, admin.userId, { ip: admin.ip, userAgent: admin.userAgent }),
        ),
      ),

    delete: os.delete
      .use(requireAdmin(adminGuard, 'player-note', 'delete'))
      .handler(({ input, context: { admin } }) =>
        auditOwnershipDenial(admin, 'delete', () =>
          svc.remove(input, admin.userId, { ip: admin.ip, userAgent: admin.userAgent }),
        ),
      ),
  });
}
