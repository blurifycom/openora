import {
  type AdminPermissionResolver,
  type Uuid,
  type AdminGrant,
  ADMIN_PERMISSION_ROUTES,
  AdminPermissionWire,
} from '@openora/core/contracts';
import { type InternalClient, upstreamDownAs503 } from '@openora/core/server';

type RemoteAdminPermissionResolverDeps = {
  client: InternalClient;
};

async function getGrants(
  deps: RemoteAdminPermissionResolverDeps,
  userId: Uuid,
): Promise<AdminGrant[]> {
  const { grants } = await ask(deps, ADMIN_PERMISSION_ROUTES.grants, AdminPermissionWire.grants, {
    userId,
  });
  return grants;
}

async function isSuperAdmin(
  deps: RemoteAdminPermissionResolverDeps,
  userId: Uuid,
): Promise<boolean> {
  const { isSuperAdmin } = await ask(
    deps,
    ADMIN_PERMISSION_ROUTES.superAdmin,
    AdminPermissionWire.superAdmin,
    { userId },
  );
  return isSuperAdmin;
}

async function ask<O>(
  deps: RemoteAdminPermissionResolverDeps,
  route: string,
  wire: { output: { parse(value: unknown): O } },
  body: { userId: Uuid },
): Promise<O> {
  try {
    return wire.output.parse(await deps.client.request('POST', route, body));
  } catch (err) {
    throw upstreamDownAs503(err);
  }
}

export function createRemoteAdminPermissionResolver(deps: RemoteAdminPermissionResolverDeps) {
  return {
    getGrants: (userId: Uuid) => getGrants(deps, userId),
    isSuperAdmin: (userId: Uuid) => isSuperAdmin(deps, userId),
  } satisfies AdminPermissionResolver;
}

export type RemoteAdminPermissionResolver = ReturnType<typeof createRemoteAdminPermissionResolver>;
