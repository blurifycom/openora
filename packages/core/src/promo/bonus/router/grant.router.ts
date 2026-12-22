import { type AdminGuard, getUserId, requireAdmin } from '@openora/core/server';
import { forfeitGrant, forfeitGrantByPlayer } from '../service/grant/forfeit-grant.js';
import { activateGrant } from '../service/grant/activate-grant.js';
import { listGrantsForAdmin, getGrantForAdmin } from '../service/grant/list-grants-for-admin.js';
import { listGrants, getGrant, listGrantEntries } from '../service/grant/list-grants.js';
import type { BonusRouterOs, BonusRouterDeps } from './shared.js';

const FORFEIT_PERMISSIONS = [
  { resource: 'bonus', action: 'cancel' },
  { resource: 'bonus', action: 'view' },
  { resource: 'player', action: 'update' },
] as const;

function canForfeit(granted: readonly (typeof FORFEIT_PERMISSIONS)[number][]): boolean {
  const holds = (resource: string, action: string) =>
    granted.some((permission) => permission.resource === resource && permission.action === action);
  return holds('bonus', 'cancel') || (holds('player', 'update') && holds('bonus', 'view'));
}

export function grantPlayerRouter(os: BonusRouterOs, { grants, lifecycle }: BonusRouterDeps) {
  return {
    list: os.grants.list.handler(({ input, context }) =>
      listGrants(grants, getUserId(context), input),
    ),

    get: os.grants.get.handler(({ input, context }) =>
      getGrant(grants, getUserId(context), input.id),
    ),

    activate: os.grants.activate.handler(async ({ input, context }) => {
      const userId = getUserId(context);
      await activateGrant(lifecycle, { userId, grantId: input.id, meta: context.clientMeta });
      return getGrant(grants, userId, input.id);
    }),

    entries: os.grants.entries.handler(({ input, context }) =>
      listGrantEntries(grants, getUserId(context), input.id, input),
    ),

    forfeit: os.grants.forfeit.handler(async ({ input, context }) => {
      const userId = getUserId(context);
      await forfeitGrantByPlayer(lifecycle, {
        userId,
        grantId: input.id,
        meta: context.clientMeta,
      });
      return getGrant(grants, userId, input.id);
    }),
  };
}

export function grantAdminRouter(
  os: BonusRouterOs,
  { grants, lifecycle }: BonusRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    list: os.admin.grants.list
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(({ input }) => listGrantsForAdmin(grants, input.userId, input)),

    forfeit: os.admin.grants.forfeit.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context);
      if (!canForfeit(await adminGuard.filterGranted(userId, FORFEIT_PERMISSIONS))) {
        await adminGuard.assert(context, 'bonus', 'cancel');
      }
      await forfeitGrant(lifecycle, {
        grantId: input.id,
        reason: 'admin',
        actor: { id: userId, isAdmin: true },
        note: input.note,
        meta: context.clientMeta,
      });
      return getGrantForAdmin(grants, input.id);
    }),
  };
}
