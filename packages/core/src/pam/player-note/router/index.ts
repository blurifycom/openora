import { implement } from '@orpc/server';
import { AdminGuard, mapErrors, type AdminCaller, type OssContext } from '@openora/core/server';
import { playerNoteContract } from '../contract/index.js';
import {
  PlayerNoteImmutableError,
  PlayerNoteNotFoundError,
  PlayerNoteOwnershipError,
  PlayerNoteService,
} from '../service/player-note.service.js';

export function createPlayerNoteRouter(svc: PlayerNoteService, adminGuard: AdminGuard) {
  const os = implement(playerNoteContract).$context<OssContext>();

  async function changeOwnNote<T>(
    caller: AdminCaller,
    action: 'update' | 'delete',
    change: () => Promise<T>,
  ) {
    return mapErrors(
      {
        NOT_FOUND: PlayerNoteNotFoundError,
        FORBIDDEN: [PlayerNoteOwnershipError, PlayerNoteImmutableError],
      },
      async () => {
        try {
          return await change();
        } catch (err) {
          if (err instanceof PlayerNoteOwnershipError) {
            adminGuard.reportDenied(caller, 'player-note', action);
          }
          throw err;
        }
      },
    );
  }

  return os.router({
    list: os.list.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'player-note', 'view');
      return svc.list({
        playerId: input.playerId,
        page: input.page,
        limit: input.limit,
        sortBy: input.sortBy,
        sortOrder: input.sortOrder,
      });
    }),

    create: os.create.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player-note', 'create');
      return svc.create(input, caller.userId, { ip: caller.ip, userAgent: caller.userAgent });
    }),

    update: os.update.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player-note', 'update');
      return changeOwnNote(caller, 'update', () =>
        svc.update(input, caller.userId, { ip: caller.ip, userAgent: caller.userAgent }),
      );
    }),

    delete: os.delete.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player-note', 'delete');
      return changeOwnNote(caller, 'delete', () =>
        svc.remove(input, caller.userId, { ip: caller.ip, userAgent: caller.userAgent }),
      );
    }),
  });
}
