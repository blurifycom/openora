import { eq, inArray, asc, desc, sql } from 'drizzle-orm';
import type { PaginationOptions } from '@openora/core/contracts';
import {
  serializeRow,
  type PermissionLevel,
  pageToOffset,
  findOneOrThrow,
} from '@openora/core/server';
import type { IamRoleSortBy } from '../../contract/index.js';
import { adminRole, type AdminRole, adminRolePermission } from '../../schema/index.js';
import type { IamDeps } from '../shared/deps.js';
import { RoleNotFoundError } from '../shared/shared.errors.js';

export function toRoleDto(row: typeof adminRole.$inferSelect) {
  return serializeRow(row, { dateFields: ['createdAt'] });
}

async function rolePermissions(deps: IamDeps, roleId: AdminRole['id']) {
  const rows = await deps.drizzle.db
    .select({ resource: adminRolePermission.resource, level: adminRolePermission.level })
    .from(adminRolePermission)
    .where(eq(adminRolePermission.roleId, roleId));
  return rows.map((r) => ({ resource: r.resource, level: r.level as PermissionLevel }));
}

async function rolePermissionsByRole(deps: IamDeps, roleIds: AdminRole['id'][]) {
  const byRole = new Map<AdminRole['id'], { resource: string; level: PermissionLevel }[]>();
  if (roleIds.length === 0) {
    return byRole;
  }
  const rows = await deps.drizzle.db
    .select({
      roleId: adminRolePermission.roleId,
      resource: adminRolePermission.resource,
      level: adminRolePermission.level,
    })
    .from(adminRolePermission)
    .where(inArray(adminRolePermission.roleId, roleIds));
  for (const r of rows) {
    const list = byRole.get(r.roleId) ?? [];
    list.push({ resource: r.resource, level: r.level });
    byRole.set(r.roleId, list);
  }
  return byRole;
}

export async function listRoles(
  deps: IamDeps,
  { page, limit, sortBy, sortOrder }: PaginationOptions<object, IamRoleSortBy>,
) {
  const offset = pageToOffset(page, limit);
  const dir = (sortOrder ?? 'asc') === 'asc' ? asc : desc;
  const ROLE_SORT_COLS = {
    name: adminRole.name,
    createdAt: adminRole.createdAt,
    key: adminRole.key,
  } as const;
  const col = ROLE_SORT_COLS[sortBy ?? 'name'];
  const [rows, countResult] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(adminRole)
      .orderBy(dir(col), desc(adminRole.id))
      .limit(limit)
      .offset(offset),
    deps.drizzle.db.select({ count: sql<number>`count(*)::int` }).from(adminRole),
  ]);
  const permissionsByRole = await rolePermissionsByRole(
    deps,
    rows.map((r) => r.id),
  );
  const items = rows.map((row) => ({
    ...toRoleDto(row),
    permissions: permissionsByRole.get(row.id) ?? [],
  }));
  return { items, total: countResult[0]?.count ?? 0, page, limit };
}

export async function getRole(deps: IamDeps, roleId: AdminRole['id']) {
  const row = findOneOrThrow(
    await deps.drizzle.db.select().from(adminRole).where(eq(adminRole.id, roleId)),
    new RoleNotFoundError(roleId),
  );
  return { ...toRoleDto(row), permissions: await rolePermissions(deps, roleId) };
}
