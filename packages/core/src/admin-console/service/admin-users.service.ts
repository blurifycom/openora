import type {
  AdminUserRow,
  AdminRoleAssignmentSummary,
  User,
  UserRole,
  ClientMeta,
} from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import type { BackofficeUserListQuery } from '../contract/index.js';
import {
  UserNotFoundError,
  SelfAccountLockoutError,
  LastActiveSuperAdminError,
} from './backoffice.errors.js';
import type { BackofficeDeps } from './get-stats.service.js';

function toAdminUser(r: AdminUserRow, assignedRoles: AdminRoleAssignmentSummary[]) {
  return {
    ...serializeRow(r, { dateFields: ['createdAt', 'lockoutUntil'] }),
    assignedRoles: assignedRoles.map(({ roleId, roleName }) => ({ roleId, roleName })),
  };
}

export async function listUsers(
  deps: BackofficeDeps,
  { role, ...options }: BackofficeUserListQuery,
) {
  const { page, limit } = options;
  const userIds = role ? await deps.roleAssignments.listUserIdsByRole(role) : undefined;
  if (userIds?.length === 0) {
    return { items: [], total: 0, page, limit };
  }
  const { rows, total } = await deps.users.list({ ...options, userIds });
  const assignments = await deps.roleAssignments.listByUserIds(rows.map((r) => r.id));
  const assignmentsByUserId = new Map<string, AdminRoleAssignmentSummary[]>();
  for (const assignment of assignments) {
    const existing = assignmentsByUserId.get(assignment.userId);
    if (existing) {
      existing.push(assignment);
    } else {
      assignmentsByUserId.set(assignment.userId, [assignment]);
    }
  }
  return {
    items: rows.map((r) => toAdminUser(r, assignmentsByUserId.get(r.id) ?? [])),
    total,
    page,
    limit,
  };
}

export async function getUser(deps: BackofficeDeps, userId: User['id']) {
  const row = await deps.users.get(userId);
  if (!row) {
    throw new UserNotFoundError(userId);
  }
  const assignedRoles = await deps.roleAssignments.listByUserIds([row.id]);
  return toAdminUser(row, assignedRoles);
}

export async function updateUser(
  deps: BackofficeDeps,
  { userId, ...data }: { userId: User['id']; isActive?: boolean; role?: UserRole },
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const row = await deps.users.update(userId, data, actorId, meta, {
    beforeWrite: (tx, current) =>
      assertKeepsAdminAccess(deps, { userId, data, actorId, current, tx }),
  });
  if (!row) {
    throw new UserNotFoundError(userId);
  }
  const assignedRoles = await deps.roleAssignments.listByUserIds([userId]);
  return toAdminUser(row, assignedRoles);
}

async function assertKeepsAdminAccess(
  deps: BackofficeDeps,
  {
    userId,
    data,
    actorId,
    current,
    tx,
  }: {
    userId: User['id'];
    data: { isActive?: boolean; role?: UserRole };
    actorId: User['id'];
    current: { isActive: boolean; role: string };
    tx: unknown;
  },
) {
  const disables = data.isActive === false && current.isActive;
  const demotes = data.role !== undefined && data.role !== current.role;
  if (!disables && !demotes) {
    return;
  }
  if (userId === actorId) {
    throw new SelfAccountLockoutError();
  }
  if (!(await deps.roleAssignments.keepsAnotherActiveSuperAdmin(userId, tx))) {
    throw new LastActiveSuperAdminError();
  }
}
