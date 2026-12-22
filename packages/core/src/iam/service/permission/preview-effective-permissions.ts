import { eq, and, inArray } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import {
  statement,
  type ResourceName,
  type PermissionLevel,
  levelRank,
} from '@openora/core/server';
import type { EffectivePermissions } from '../../contract/index.js';
import { adminRoleAssignment, adminRole, adminRolePermission } from '../../schema/index.js';
import type { IamDeps } from '../shared/deps.js';

async function assignedRoleIds(deps: IamDeps, userId: User['id']): Promise<string[]> {
  const assignments = await deps.drizzle.db
    .select({ roleId: adminRoleAssignment.roleId })
    .from(adminRoleAssignment)
    .where(eq(adminRoleAssignment.userId, userId));
  return assignments.map((a) => a.roleId);
}

export async function previewEffectivePermissions(
  deps: IamDeps,
  input: { userId: User['id'] } | { roleIds: string[] },
): Promise<EffectivePermissions> {
  const roleIds = 'userId' in input ? await assignedRoleIds(deps, input.userId) : input.roleIds;

  if (roleIds.length === 0) {
    return { permissions: [] };
  }

  const superRows = await deps.drizzle.db
    .select({ id: adminRole.id })
    .from(adminRole)
    .where(and(inArray(adminRole.id, roleIds), eq(adminRole.isSuperAdmin, true)));
  if (superRows.length > 0) {
    return {
      permissions: (Object.keys(statement) as ResourceName[]).map((resource) => ({
        resource,
        level: 'read_write',
      })),
    };
  }

  const rows = await deps.drizzle.db
    .select({ resource: adminRolePermission.resource, level: adminRolePermission.level })
    .from(adminRolePermission)
    .where(inArray(adminRolePermission.roleId, roleIds));

  const max = new Map<string, PermissionLevel>();
  for (const r of rows) {
    const level = r.level as PermissionLevel;
    const cur = max.get(r.resource);
    if (!cur || levelRank(level) > levelRank(cur)) {
      max.set(r.resource, level);
    }
  }
  return {
    permissions: [...max.entries()].map(([resource, level]) => ({ resource, level })),
  };
}
