import { eq, and, asc, desc, sql } from 'drizzle-orm';
import type { User, PageQuery, SortOrder } from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import { serializeRow, findOneOrThrow, pageToOffset } from '@openora/core/server';
import { adminRoleAssignment, type AdminRole, adminRole } from '../../schema/index.js';
import { activeSuperAdminHoldings } from '../../shared/super-admin-retention.js';
import { assertSuperAdmin } from '../shared/assert-super-admin.js';
import { changeGrants } from '../shared/change-grants.js';
import type { IamDeps, Caller } from '../shared/deps.js';
import { RoleNotFoundError } from '../shared/shared.errors.js';
import {
  AdminUserNotFoundError,
  NotAnAdminUserError,
  LastSuperAdminError,
} from './assignment.errors.js';

function toAssignmentDto(row: typeof adminRoleAssignment.$inferSelect) {
  return serializeRow(row, { dateFields: ['createdAt'] });
}

export async function assignRole(
  deps: IamDeps,
  input: { userId: User['id']; roleId: AdminRole['id']; caller: Caller },
) {
  await assertSuperAdmin(deps, input.caller);
  findOneOrThrow(
    await deps.drizzle.db.select().from(adminRole).where(eq(adminRole.id, input.roleId)),
    new RoleNotFoundError(input.roleId),
  );

  const target = findOneOrThrow(
    await deps.drizzle.db.select({ role: user.role }).from(user).where(eq(user.id, input.userId)),
    new AdminUserNotFoundError(input.userId),
  );
  if (target.role !== 'admin') {
    throw new NotAnAdminUserError();
  }

  const [existing] = await deps.drizzle.db
    .select()
    .from(adminRoleAssignment)
    .where(
      and(
        eq(adminRoleAssignment.userId, input.userId),
        eq(adminRoleAssignment.roleId, input.roleId),
      ),
    );
  if (existing) {
    return toAssignmentDto(existing);
  }

  const row = await changeGrants(deps, input.caller, async (txn) => ({
    result: findOneOrThrow(
      await txn
        .insert(adminRoleAssignment)
        .values({ userId: input.userId, roleId: input.roleId })
        .returning(),
      new RoleNotFoundError(input.roleId),
    ),
    affectedUserIds: [input.userId],
  }));
  const dto = toAssignmentDto(row);
  deps.events.emit('iam.role.assigned', {
    roleId: input.roleId,
    userId: input.userId,
    actorId: input.caller.userId,
    ip: input.caller.ip ?? null,
    userAgent: input.caller.userAgent ?? null,
  });
  return dto;
}

export async function unassignRole(
  deps: IamDeps,
  input: {
    userId: User['id'];
    roleId: AdminRole['id'];
    caller: Caller;
  },
): Promise<{ success: true }> {
  await assertSuperAdmin(deps, input.caller);
  const role = findOneOrThrow(
    await deps.drizzle.db.select().from(adminRole).where(eq(adminRole.id, input.roleId)),
    new RoleNotFoundError(input.roleId),
  );

  const deleted = await changeGrants(
    deps,
    input.caller,
    async (txn) => {
      if (role.isSuperAdmin) {
        const remaining = (await activeSuperAdminHoldings(txn)).filter(
          (h) => !(h.userId === input.userId && h.roleId === input.roleId),
        );
        if (remaining.length === 0) {
          throw new LastSuperAdminError();
        }
      }

      const removed = await txn
        .delete(adminRoleAssignment)
        .where(
          and(
            eq(adminRoleAssignment.userId, input.userId),
            eq(adminRoleAssignment.roleId, input.roleId),
          ),
        )
        .returning({ id: adminRoleAssignment.id });
      const wasAssigned = removed.length > 0;
      return { result: wasAssigned, affectedUserIds: wasAssigned ? [input.userId] : [] };
    },
    { superAdminManagement: role.isSuperAdmin },
  );

  if (deleted) {
    deps.events.emit('iam.role.revoked', {
      roleId: input.roleId,
      userId: input.userId,
      actorId: input.caller.userId,
      ip: input.caller.ip ?? null,
      userAgent: input.caller.userAgent ?? null,
    });
  }
  return { success: true };
}

export async function listAssignments(
  deps: IamDeps,
  input: PageQuery & { userId?: User['id']; sortOrder?: SortOrder },
) {
  const { page, limit, userId, sortOrder } = input;
  const offset = pageToOffset(page, limit);
  const where = userId ? eq(adminRoleAssignment.userId, userId) : undefined;
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;

  const [rows, countResult] = await Promise.all([
    deps.drizzle.db
      .select({
        id: adminRoleAssignment.id,
        userId: adminRoleAssignment.userId,
        roleId: adminRoleAssignment.roleId,
        createdAt: adminRoleAssignment.createdAt,
        roleName: adminRole.name,
        roleKey: adminRole.key,
      })
      .from(adminRoleAssignment)
      .innerJoin(adminRole, eq(adminRole.id, adminRoleAssignment.roleId))
      .where(where)
      .orderBy(dir(adminRoleAssignment.createdAt), desc(adminRoleAssignment.id))
      .limit(limit)
      .offset(offset),
    deps.drizzle.db
      .select({ count: sql<number>`count(*)::int` })
      .from(adminRoleAssignment)
      .where(where),
  ]);

  const items = rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    roleId: r.roleId,
    createdAt: r.createdAt.toISOString(),
    roleName: r.roleName,
    roleKey: r.roleKey ?? null,
  }));
  return { items, total: countResult[0]?.count ?? 0, page, limit };
}

export async function forceLogout(deps: IamDeps, input: { userId: User['id']; caller: Caller }) {
  await assertSuperAdmin(deps, input.caller);
  if (!deps.sessionCommands) {
    throw new Error('SessionCommands adapter not provided');
  }
  await deps.sessionCommands.revokeAll(input.userId, input.caller.userId);
  return { success: true as const };
}
