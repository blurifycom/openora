import type {
  AdminRoleAssignmentDirectory,
  AdminRoleAssignmentSummary,
} from '@openora/core/contracts';
import { UuidSchema } from '@openora/core/contracts';
import { DrizzleService, type DrizzleTx } from '@openora/core/server';
import { and, eq, inArray, or } from 'drizzle-orm';
import { adminRole, adminRoleAssignment } from '../schema/index.js';
import {
  activeSuperAdminHoldings,
  lockSuperAdminManagement,
} from '../shared/super-admin-retention.js';

type DrizzleAdminRoleAssignmentDirectoryDeps = {
  drizzle: DrizzleService;
};

async function listByUserIds(
  deps: DrizzleAdminRoleAssignmentDirectoryDeps,
  userIds: readonly string[],
): Promise<AdminRoleAssignmentSummary[]> {
  if (userIds.length === 0) {
    return [];
  }
  return deps.drizzle.db
    .select({
      userId: adminRoleAssignment.userId,
      roleId: adminRoleAssignment.roleId,
      roleName: adminRole.name,
    })
    .from(adminRoleAssignment)
    .innerJoin(adminRole, eq(adminRole.id, adminRoleAssignment.roleId))
    .where(inArray(adminRoleAssignment.userId, userIds));
}

async function listUserIdsByRole(
  deps: DrizzleAdminRoleAssignmentDirectoryDeps,
  roleIdOrKey: string,
): Promise<string[]> {
  const rows = await deps.drizzle.db
    .selectDistinct({ userId: adminRoleAssignment.userId })
    .from(adminRoleAssignment)
    .innerJoin(adminRole, eq(adminRole.id, adminRoleAssignment.roleId))
    .where(
      or(
        eq(adminRole.key, roleIdOrKey),
        UuidSchema.safeParse(roleIdOrKey).success ? eq(adminRole.id, roleIdOrKey) : undefined,
      ),
    );
  return rows.map((r) => r.userId);
}

async function keepsAnotherActiveSuperAdmin(userId: string, tx: unknown): Promise<boolean> {
  const txn = tx as DrizzleTx;
  await lockSuperAdminManagement(txn);
  const [held] = await txn
    .select({ id: adminRoleAssignment.id })
    .from(adminRoleAssignment)
    .innerJoin(adminRole, eq(adminRole.id, adminRoleAssignment.roleId))
    .where(and(eq(adminRoleAssignment.userId, userId), eq(adminRole.isSuperAdmin, true)))
    .limit(1);
  if (!held) {
    return true;
  }
  const holdings = await activeSuperAdminHoldings(txn);
  return holdings.some((h) => h.userId !== userId);
}

export function createDrizzleAdminRoleAssignmentDirectory(
  deps: DrizzleAdminRoleAssignmentDirectoryDeps,
) {
  return {
    listByUserIds: (userIds: readonly string[]) => listByUserIds(deps, userIds),
    listUserIdsByRole: (roleIdOrKey: string) => listUserIdsByRole(deps, roleIdOrKey),
    keepsAnotherActiveSuperAdmin,
  } satisfies AdminRoleAssignmentDirectory;
}

export type DrizzleAdminRoleAssignmentDirectory = ReturnType<
  typeof createDrizzleAdminRoleAssignmentDirectory
>;
