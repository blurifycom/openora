import { createLogger } from '@openora/core/server';
import { createDbAdminPermissionResolver } from '../permission/db-admin-permission-resolver.js';
import type { IamDeps, Caller } from './deps.js';
import { NotSuperAdminError } from './shared.errors.js';

const logger = createLogger('iam-service');

export function callerGrants(deps: IamDeps, caller: Caller) {
  return createDbAdminPermissionResolver({ drizzle: deps.drizzle }).getGrants(caller.userId);
}

export async function assertSuperAdmin(deps: IamDeps, caller: Caller) {
  if (
    !(await createDbAdminPermissionResolver({ drizzle: deps.drizzle }).isSuperAdmin(caller.userId))
  ) {
    emitDenied(deps, caller, 'admin', 'update');
    throw new NotSuperAdminError();
  }
}

export function emitDenied(deps: IamDeps, caller: Caller, resource: string, action: string) {
  void (async () => {
    const playerId =
      caller.role === 'player'
        ? await deps.identityReader.getPlayerIdByUserIdSafe(caller.userId)
        : null;
    try {
      deps.events.emit('identity.user.unauthorized_access', {
        userId: caller.userId,
        playerId,
        resource,
        action,
        ip: caller.ip,
        userAgent: caller.userAgent,
        role: caller.role,
      });
    } catch (err) {
      logger.error({ err, userId: caller.userId, resource, action }, 'denial audit event failed');
    }
  })();
}
