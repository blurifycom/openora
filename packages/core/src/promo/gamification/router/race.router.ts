import { listActiveRaces } from '../service/race/list-active-races.js';
import { getRaceForPlayer } from '../service/race/get-race-for-player.js';
import { listRaces } from '../service/race/list-races.js';
import { getRace } from '../service/race/get-race.js';
import { createRace } from '../service/race/create-race.js';
import { updateRace } from '../service/race/update-race.js';
import { getUserId, type AdminGuard, requireAdmin } from '@openora/core/server';
import type { GamificationOs, GamificationRouterDeps } from './shared.js';

export function raceRouter(os: GamificationOs, { races }: GamificationRouterDeps) {
  return {
    listActive: os.races.listActive.handler(() => listActiveRaces(races, new Date())),

    get: os.races.get.handler(({ input, context }) =>
      getRaceForPlayer(races, input.raceId, getUserId(context)),
    ),
  };
}

export function raceAdminRouter(
  os: GamificationOs,
  { raceAdmin }: GamificationRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    list: os.admin.races.list
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(() => listRaces(raceAdmin)),

    get: os.admin.races.get
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(({ input }) => getRace(raceAdmin, input.raceId)),

    create: os.admin.races.create
      .use(requireAdmin(adminGuard, 'bonus', 'update'))
      .handler(({ input, context: { admin: caller } }) =>
        createRace(raceAdmin, caller.userId, input),
      ),

    update: os.admin.races.update
      .use(requireAdmin(adminGuard, 'bonus', 'update'))
      .handler(({ input, context: { admin: caller } }) =>
        updateRace(raceAdmin, caller.userId, input),
      ),
  };
}
