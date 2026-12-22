import { eq } from 'drizzle-orm';
import { type PermissionLevel, findOneOrThrow, isLevelSufficient } from '@openora/core/server';
import {
  type AdminRole,
  adminRole,
  adminRolePermission,
  adminRoleAssignment,
} from '../../schema/index.js';
import { validateGrants } from '../permission/list-catalog.js';
import { GrantEscalationError } from '../permission/permission.errors.js';
import { grantsToLevelMap } from '../permission/report-access-denied.js';
import { assertSuperAdmin, callerGrants, emitDenied } from '../shared/assert-super-admin.js';
import { changeGrants } from '../shared/change-grants.js';
import type { IamDeps, Caller } from '../shared/deps.js';
import { RoleNotFoundError } from '../shared/shared.errors.js';
import { getRole } from './list-roles.js';
import { ProtectedRoleError } from './role.errors.js';

export async function setRolePermissions(
  deps: IamDeps,
  input: {
    roleId: AdminRole['id'];
    grants: ReadonlyArray<{ resource: string; level: PermissionLevel }>;
    caller: Caller;
  },
) {
  await assertSuperAdmin(deps, input.caller);
  const role = findOneOrThrow(
    await deps.drizzle.db.select().from(adminRole).where(eq(adminRole.id, input.roleId)),
    new RoleNotFoundError(input.roleId),
  );

  if (role.isSuperAdmin) {
    throw new ProtectedRoleError();
  }

  validateGrants(input.grants);

  const callerMap = grantsToLevelMap(await callerGrants(deps, input.caller));
  for (const g of input.grants) {
    if (g.level === 'no_access') {
      continue;
    }
    const have = callerMap[g.resource] ?? 'no_access';
    if (!isLevelSufficient(have, g.level)) {
      emitDenied(deps, input.caller, g.resource, 'update');
      throw new GrantEscalationError();
    }
  }

  const persist = input.grants.filter((g) => g.level !== 'no_access');
  const { before, after } = await changeGrants(deps, input.caller, async (txn) => {
    const beforeRows = await txn
      .select({ resource: adminRolePermission.resource, level: adminRolePermission.level })
      .from(adminRolePermission)
      .where(eq(adminRolePermission.roleId, input.roleId));

    await txn.delete(adminRolePermission).where(eq(adminRolePermission.roleId, input.roleId));

    if (persist.length > 0) {
      await txn
        .insert(adminRolePermission)
        .values(persist.map((g) => ({ ...g, roleId: input.roleId })));
    }

    const afterRows = await txn
      .select({ resource: adminRolePermission.resource, level: adminRolePermission.level })
      .from(adminRolePermission)
      .where(eq(adminRolePermission.roleId, input.roleId));

    const holders = await txn
      .select({ userId: adminRoleAssignment.userId })
      .from(adminRoleAssignment)
      .where(eq(adminRoleAssignment.roleId, input.roleId));

    const toLevels = (rows: { resource: string; level: string }[]) =>
      rows.map((r) => ({ resource: r.resource, level: r.level as PermissionLevel }));
    return {
      result: { before: toLevels(beforeRows), after: toLevels(afterRows) },
      affectedUserIds: holders.map((h) => h.userId),
    };
  });

  deps.events.emit('iam.role.permissions.changed', {
    roleId: input.roleId,
    before,
    after,
    actorId: input.caller.userId,
    ip: input.caller.ip ?? null,
    userAgent: input.caller.userAgent ?? null,
  });

  return getRole(deps, input.roleId);
}
