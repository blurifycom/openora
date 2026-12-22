import { getUserId, mapErrors } from '@openora/core/server';
import {
  RaceNotFoundError,
  RaceClosedError,
  RacePositionsInvalidError,
} from '../service/race/race.errors.js';
import { listActiveRaces } from '../service/race/list-active-races.js';
import { getRaceForPlayer } from '../service/race/get-race-for-player.js';
import { listRaces } from '../service/race/list-races.js';
import { getRace } from '../service/race/get-race.js';
import { createRace } from '../service/race/create-race.js';
import { updateRace } from '../service/race/update-race.js';
import { type AdminGuard } from '@openora/core/server';
import { type GamificationOs, type GamificationRouterDeps } from './shared.js';

export function raceRouter(os: GamificationOs, { races }: GamificationRouterDeps) {
  return {
    listActive: os.races.listActive.handler(() => listActiveRaces(races, new Date())),

    get: os.races.get.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: RaceNotFoundError }, () =>
        getRaceForPlayer(races, input.raceId, getUserId(context)),
      ),
    ),
  };
}

export function raceAdminRouter(
  os: GamificationOs,
  { raceAdmin }: GamificationRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    list: os.admin.races.list.handler(async ({ context }) => {
      await adminGuard.assert(context, 'bonus', 'view');
      return listRaces(raceAdmin);
    }),

    get: os.admin.races.get.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'bonus', 'view');
      return mapErrors({ NOT_FOUND: RaceNotFoundError }, () => getRace(raceAdmin, input.raceId));
    }),

    create: os.admin.races.create.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors({ BAD_REQUEST: RacePositionsInvalidError }, () =>
        createRace(raceAdmin, userId, input),
      );
    }),

    update: os.admin.races.update.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors(
        {
          BAD_REQUEST: RacePositionsInvalidError,
          CONFLICT: RaceClosedError,
          NOT_FOUND: RaceNotFoundError,
        },
        () => updateRace(raceAdmin, userId, input),
      );
    }),
  };
}
