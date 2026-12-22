import { ADMIN_PERMISSION_RESOLVER, CACHE, domainEventSchemas } from '@openora/core/contracts';
import {
  DRIZZLE,
  optionalPort,
  type PluginContext,
  type CoreTokenCatalog,
} from '@openora/core/server';
import { DbAdminPermissionResolver } from '../service/permission/db-admin-permission-resolver.js';

export function registerPermissionResolver(ctx: PluginContext<CoreTokenCatalog>) {
  let resolverRef: DbAdminPermissionResolver | null = null;
  ctx.provide(ADMIN_PERMISSION_RESOLVER, (c) => {
    resolverRef = new DbAdminPermissionResolver(c.get(DRIZZLE), optionalPort(c, CACHE));
    return resolverRef;
  });

  for (const event of ['iam.role.assigned', 'iam.role.revoked'] as const) {
    ctx.events.on(event, (payload) => {
      const parsed = domainEventSchemas[event].safeParse(payload);
      if (!parsed.success || !resolverRef) {
        return;
      }
      return resolverRef.invalidateUser(parsed.data.userId);
    });
  }
  ctx.events.on('iam.role.permissions.changed', (payload) => {
    const parsed = domainEventSchemas['iam.role.permissions.changed'].safeParse(payload);
    if (!parsed.success || !resolverRef) {
      return;
    }
    return resolverRef.invalidateRole(parsed.data.roleId);
  });
}
