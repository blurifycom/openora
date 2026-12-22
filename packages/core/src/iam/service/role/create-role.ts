import { eq } from 'drizzle-orm';
import { findOneOrThrow } from '@openora/core/server';
import { adminRole, type AdminRole, adminRoleAssignment } from '../../schema/index.js';
import { assertSuperAdmin } from '../shared/assert-super-admin.js';
import { changeGrants } from '../shared/change-grants.js';
import type { IamDeps, Caller } from '../shared/deps.js';
import { RoleNotFoundError } from '../shared/shared.errors.js';
import { toRoleDto } from './list-roles.js';
import { ProtectedRoleError } from './role.errors.js';

export async function createRole(deps: IamDeps, input: { name: string; caller: Caller }) {
  await assertSuperAdmin(deps, input.caller);
  const row = findOneOrThrow(
    await deps.drizzle.db.insert(adminRole).values({ name: input.name }).returning(),
    new RoleNotFoundError(input.name),
  );
  const dto = toRoleDto(row);
  deps.events.emit('iam.role.created', {
    roleId: dto.id,
    name: dto.name,
    actorId: input.caller.userId,
    ip: input.caller.ip ?? null,
    userAgent: input.caller.userAgent ?? null,
  });
  return dto;
}

export async function updateRole(
  deps: IamDeps,
  input: { roleId: AdminRole['id']; name?: string; caller: Caller },
) {
  await assertSuperAdmin(deps, input.caller);
  const { row, previousName } = await deps.drizzle.db.transaction(async (tx) => {
    const existing = findOneOrThrow(
      await tx.select().from(adminRole).where(eq(adminRole.id, input.roleId)).for('update'),
      new RoleNotFoundError(input.roleId),
    );

    if (existing.isSuperAdmin) {
      throw new ProtectedRoleError();
    }

    const patch: Partial<typeof adminRole.$inferInsert> = {};
    if (input.name !== undefined) {
      patch.name = input.name;
    }

    const row = findOneOrThrow(
      await tx.update(adminRole).set(patch).where(eq(adminRole.id, input.roleId)).returning(),
      new RoleNotFoundError(input.roleId),
    );
    return { row, previousName: existing.name };
  });
  const dto = toRoleDto(row);
  deps.events.emit('iam.role.updated', {
    roleId: dto.id,
    name: input.name,
    previousName: input.name === undefined ? undefined : previousName,
    actorId: input.caller.userId,
    ip: input.caller.ip ?? null,
    userAgent: input.caller.userAgent ?? null,
  });
  return dto;
}

export async function deleteRole(
  deps: IamDeps,
  input: { roleId: AdminRole['id']; caller: Caller },
): Promise<{ success: true }> {
  await assertSuperAdmin(deps, input.caller);
  const row = findOneOrThrow(
    await deps.drizzle.db.select().from(adminRole).where(eq(adminRole.id, input.roleId)),
    new RoleNotFoundError(input.roleId),
  );
  if (row.isSystem || row.isSuperAdmin) {
    throw new ProtectedRoleError();
  }

  const affectedUserIds = await changeGrants(deps, input.caller, async (txn) => {
    const holders = await txn
      .select({ userId: adminRoleAssignment.userId })
      .from(adminRoleAssignment)
      .where(eq(adminRoleAssignment.roleId, input.roleId))
      .for('update');

    await txn.delete(adminRole).where(eq(adminRole.id, input.roleId));

    const holderIds = holders.map((h) => h.userId);
    return { result: holderIds, affectedUserIds: holderIds };
  });

  for (const userId of affectedUserIds) {
    deps.events.emit('iam.role.revoked', {
      roleId: input.roleId,
      userId,
      actorId: input.caller.userId,
      ip: input.caller.ip ?? null,
      userAgent: input.caller.userAgent ?? null,
    });
  }
  deps.events.emit('iam.role.deleted', {
    roleId: input.roleId,
    name: row.name,
    actorId: input.caller.userId,
    ip: input.caller.ip ?? null,
    userAgent: input.caller.userAgent ?? null,
  });
  return { success: true };
}
