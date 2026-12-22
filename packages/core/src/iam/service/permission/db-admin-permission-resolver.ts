import { eq } from 'drizzle-orm';
import type {
  User,
  AdminPermissionResolver,
  CacheAdapter,
  AdminGrant,
} from '@openora/core/contracts';
import { DrizzleService, cached, invalidate } from '@openora/core/server';
import { adminRole, adminRoleAssignment, type AdminRole } from '../../schema/index.js';
import { loadAdminGrants } from '../../shared/admin-grants.js';

const GRANTS_CACHE_TTL_MS = 10_000;

const grantsCacheKey = (userId: User['id']) => `admin-grants:${userId}`;

const superAdminCacheKey = (userId: User['id']) => `admin-super:${userId}`;

type DbAdminPermissionResolverDeps = {
  drizzle: DrizzleService;
  cache?: CacheAdapter;
};

function getGrants(deps: DbAdminPermissionResolverDeps, userId: User['id']) {
  return cached(deps.cache, grantsCacheKey(userId), GRANTS_CACHE_TTL_MS, () =>
    loadGrants(deps, userId),
  );
}

function isSuperAdmin(deps: DbAdminPermissionResolverDeps, userId: User['id']) {
  return cached(deps.cache, superAdminCacheKey(userId), GRANTS_CACHE_TTL_MS, () =>
    loadSuperAdmin(deps, userId),
  );
}

async function loadSuperAdmin(
  deps: DbAdminPermissionResolverDeps,
  userId: User['id'],
): Promise<boolean> {
  const rows = await deps.drizzle.db
    .select({ isSuperAdmin: adminRole.isSuperAdmin })
    .from(adminRoleAssignment)
    .innerJoin(adminRole, eq(adminRole.id, adminRoleAssignment.roleId))
    .where(eq(adminRoleAssignment.userId, userId));

  return rows.some((r) => r.isSuperAdmin);
}

async function loadGrants(
  deps: DbAdminPermissionResolverDeps,
  userId: User['id'],
): Promise<AdminGrant[]> {
  return (await loadAdminGrants(deps.drizzle.db, [userId])).get(userId) ?? [];
}

async function invalidateUser(deps: DbAdminPermissionResolverDeps, userId: User['id']) {
  await invalidate(deps.cache, [grantsCacheKey(userId), superAdminCacheKey(userId)]);
}

async function invalidateRole(deps: DbAdminPermissionResolverDeps, roleId: AdminRole['id']) {
  const holders = await deps.drizzle.db
    .select({ userId: adminRoleAssignment.userId })
    .from(adminRoleAssignment)
    .where(eq(adminRoleAssignment.roleId, roleId));
  if (holders.length > 0) {
    await invalidate(
      deps.cache,
      holders.flatMap((h) => [grantsCacheKey(h.userId), superAdminCacheKey(h.userId)]),
    );
  }
}

export function createDbAdminPermissionResolver(deps: DbAdminPermissionResolverDeps) {
  return {
    getGrants: (userId: User['id']) => getGrants(deps, userId),
    isSuperAdmin: (userId: User['id']) => isSuperAdmin(deps, userId),
    invalidateUser: (userId: User['id']) => invalidateUser(deps, userId),
    invalidateRole: (roleId: AdminRole['id']) => invalidateRole(deps, roleId),
  } satisfies AdminPermissionResolver & Record<string, unknown>;
}

export type DbAdminPermissionResolver = ReturnType<typeof createDbAdminPermissionResolver>;
