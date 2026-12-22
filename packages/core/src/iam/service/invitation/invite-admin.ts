import { asc, desc, sql, eq, and, gt } from 'drizzle-orm';
import {
  HOUR_MS,
  type PaginationOptions,
  DAY_MS,
  type ClientMeta,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import { serializeRow, pageToOffset, findOneOrThrow, assertRateLimit } from '@openora/core/server';
import type { IamInvitationSortBy } from '../../contract/index.js';
import {
  adminInvitation,
  type AdminRole,
  adminRole,
  adminRoleAssignment,
} from '../../schema/index.js';
import { generateInvitationToken, hashInvitationToken } from '../../shared/invitation-token.js';
import { assertSuperAdmin } from '../shared/assert-super-admin.js';
import type { IamDeps, Caller } from '../shared/deps.js';
import { RoleNotFoundError } from '../shared/shared.errors.js';
import { InvitationNotFoundError, InvitationConflictError } from './invitation.errors.js';

function toInvitationDto({ tokenHash: _tokenHash, ...row }: typeof adminInvitation.$inferSelect) {
  return serializeRow(row, { dateFields: ['expiresAt', 'acceptedAt', 'createdAt'] });
}

const ACCEPT_INVITATION_RATE_LIMIT = {
  limit: 5,
  windowMs: HOUR_MS,
  onUnavailable: 'deny',
} as const;

export async function listInvitations(
  deps: IamDeps,
  { page, limit, sortBy, sortOrder }: PaginationOptions<object, IamInvitationSortBy>,
) {
  const offset = pageToOffset(page, limit);
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const INV_SORT_COLS = {
    createdAt: adminInvitation.createdAt,
    expiresAt: adminInvitation.expiresAt,
    email: adminInvitation.email,
    status: adminInvitation.status,
    acceptedAt: adminInvitation.acceptedAt,
  } as const;
  const col = INV_SORT_COLS[sortBy ?? 'createdAt'];
  const [rows, countResult] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(adminInvitation)
      .orderBy(dir(col), desc(adminInvitation.id))
      .limit(limit)
      .offset(offset),
    deps.drizzle.db.select({ count: sql<number>`count(*)::int` }).from(adminInvitation),
  ]);
  return { items: rows.map(toInvitationDto), total: countResult[0]?.count ?? 0, page, limit };
}

export async function inviteAdmin(
  deps: IamDeps,
  input: { email: string; roleId: AdminRole['id']; caller: Caller },
) {
  await assertSuperAdmin(deps, input.caller);
  findOneOrThrow(
    await deps.drizzle.db.select().from(adminRole).where(eq(adminRole.id, input.roleId)),
    new RoleNotFoundError(input.roleId),
  );

  const token = generateInvitationToken();
  const expiresAt = new Date(Date.now() + 7 * DAY_MS);

  const row = findOneOrThrow(
    await deps.drizzle.db
      .insert(adminInvitation)
      .values({
        email: input.email,
        roleId: input.roleId,
        tokenHash: hashInvitationToken(token),
        status: 'pending',
        expiresAt,
      })
      .returning(),
    new InvitationNotFoundError(input.email),
  );

  await deps.mailDispatch.toAddress({
    email: input.email,
    locale: 'en',
    template: {
      key: 'adminInvitation',
      data: { token, expiresAt: expiresAt.toISOString(), email: input.email },
    },
    idempotencyKey: `admin-invitation:${row.id}`,
  });

  deps.events.emit('iam.invitation.created', {
    email: row.email,
    roleId: row.roleId,
    invitationId: row.id,
    actorId: input.caller.userId,
    ip: input.caller.ip ?? null,
    userAgent: input.caller.userAgent ?? null,
  });

  return toInvitationDto(row);
}

export async function acceptInvitation(
  deps: IamDeps,
  input: { token: string; name: string; password: string },
  meta?: ClientMeta,
): Promise<{ success: true; email: string }> {
  const rateLimitKey = makeRateLimitKey(
    RATE_LIMIT_KEYS.ADMIN_INVITATION_ACCEPT_IP,
    meta?.ip ?? 'unknown',
  );
  await assertRateLimit(deps.rateLimiter, rateLimitKey, ACCEPT_INVITATION_RATE_LIMIT);

  const now = new Date();
  const { row, userId } = await deps.drizzle.db.transaction(async (tx) => {
    const row = findOneOrThrow(
      await tx
        .update(adminInvitation)
        .set({ status: 'accepted', acceptedAt: now })
        .where(
          and(
            eq(adminInvitation.tokenHash, hashInvitationToken(input.token)),
            eq(adminInvitation.status, 'pending'),
            gt(adminInvitation.expiresAt, now),
          ),
        )
        .returning(),
      new InvitationConflictError(),
    );
    const { id: userId } = await deps.userCommands.createAdmin(
      { email: row.email, name: input.name, password: input.password },
      tx,
    );
    await tx.insert(adminRoleAssignment).values({ userId, roleId: row.roleId });
    return { row, userId };
  });
  await deps.rateLimiter?.reset(rateLimitKey);

  deps.events.emit('iam.invitation.accepted', {
    email: row.email,
    roleId: row.roleId,
    invitationId: row.id,
    userId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });

  return { success: true, email: row.email };
}
