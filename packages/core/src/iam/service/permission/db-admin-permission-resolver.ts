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

export class DbAdminPermissionResolver implements AdminPermissionResolver {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly cache?: CacheAdapter,
  ) {}

  getGrants(userId: User['id']) {
    return cached(this.cache, grantsCacheKey(userId), GRANTS_CACHE_TTL_MS, () =>
      this.loadGrants(userId),
    );
  }

  isSuperAdmin(userId: User['id']) {
    return cached(this.cache, superAdminCacheKey(userId), GRANTS_CACHE_TTL_MS, () =>
      this.loadSuperAdmin(userId),
    );
  }

  private async loadSuperAdmin(userId: User['id']): Promise<boolean> {
    const rows = await this.drizzle.db
      .select({ isSuperAdmin: adminRole.isSuperAdmin })
      .from(adminRoleAssignment)
      .innerJoin(adminRole, eq(adminRole.id, adminRoleAssignment.roleId))
      .where(eq(adminRoleAssignment.userId, userId));

    return rows.some((r) => r.isSuperAdmin);
  }

  private async loadGrants(userId: User['id']): Promise<AdminGrant[]> {
    return (await loadAdminGrants(this.drizzle.db, [userId])).get(userId) ?? [];
  }

  async invalidateUser(userId: User['id']) {
    await invalidate(this.cache, [grantsCacheKey(userId), superAdminCacheKey(userId)]);
  }

  async invalidateRole(roleId: AdminRole['id']) {
    const holders = await this.drizzle.db
      .select({ userId: adminRoleAssignment.userId })
      .from(adminRoleAssignment)
      .where(eq(adminRoleAssignment.roleId, roleId));
    if (holders.length > 0) {
      await invalidate(
        this.cache,
        holders.flatMap((h) => [grantsCacheKey(h.userId), superAdminCacheKey(h.userId)]),
      );
    }
  }
}
