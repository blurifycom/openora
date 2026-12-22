import {
  ADMIN_PERMISSION_RESOLVER,
  CACHE,
  createCell,
  domainEventSchemas,
} from '@openora/core/contracts';
import {
  DRIZZLE,
  optionalPort,
  type PluginContext,
  type CoreTokenCatalog,
} from '@openora/core/server';
import {
  createDbAdminPermissionResolver,
  type DbAdminPermissionResolver,
} from '../service/permission/db-admin-permission-resolver.js';

export function registerPermissionResolver(ctx: PluginContext<CoreTokenCatalog>) {
  const resolverRef = createCell<DbAdminPermissionResolver | null>(null);
  ctx.provide(ADMIN_PERMISSION_RESOLVER, (c) => {
    const resolver = createDbAdminPermissionResolver({
      drizzle: c.get(DRIZZLE),
      cache: optionalPort(c, CACHE),
    });
    resolverRef.set(resolver);
    return resolver;
  });

  for (const event of ['iam.role.assigned', 'iam.role.revoked'] as const) {
    ctx.events.on(event, (payload) => {
      const parsed = domainEventSchemas[event].safeParse(payload);
      const resolver = resolverRef.get();
      if (!parsed.success || !resolver) {
        return;
      }
      return resolver.invalidateUser(parsed.data.userId);
    });
  }
  ctx.events.on('iam.role.permissions.changed', (payload) => {
    const parsed = domainEventSchemas['iam.role.permissions.changed'].safeParse(payload);
    const resolver = resolverRef.get();
    if (!parsed.success || !resolver) {
      return;
    }
    return resolver.invalidateRole(parsed.data.roleId);
  });
}
