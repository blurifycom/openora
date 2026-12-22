import {
  type AdminUserDirectory,
  type AdminUserListOptions,
  type ClientMeta,
  type KycStatus,
  type MailRecipientDirectory,
  type McpTokenAutomaticRevokeReason,
  type McpTokenRevocation,
  type PlayerIdSearchOptions,
  KycStatusSchema,
  normalizeKycStatus,
  UuidSchema,
} from '@openora/core/contracts';
import { DrizzleService, likeContains, pageToOffset, type EventBus } from '@openora/core/server';
import {
  asc,
  count as countRows,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  and,
} from 'drizzle-orm';
import { user } from './schema/index.js';
import type { PlayEligibilityPublisher } from './service/eligibility/play-eligibility-publisher.js';
import { expireActiveSessions } from './service/session/revoke-all-sessions.js';
import { player } from '@openora/core/pam/schema/profile';

const PLAYER_LOOKUP_COLUMNS = {
  playerId: player.id,
  userId: player.userId,
  username: user.username,
  kycStatus: player.kycStatus,
  email: user.email,
  language: user.language,
  avatarUrl: user.image,
  createdAt: player.createdAt,
  level: player.level,
  currency: player.currency,
};

function withKycStatus<T extends { kycStatus: string | null }>(row: T) {
  const kyc = KycStatusSchema.safeParse(row.kycStatus);
  return { ...row, kycStatus: kyc.success ? normalizeKycStatus(kyc.data) : null };
}

function toRow(r: typeof user.$inferSelect) {
  return {
    id: r.id,
    email: r.email,
    name: r.name ?? null,
    createdAt: r.createdAt,
    isActive: r.isActive,
    role: r.role,
    language: r.language ?? null,
    failedLoginAttempts: r.failedLoginAttempts,
    lockoutUntil: r.lockoutUntil,
  };
}

function twoFactorFilter(enabled: boolean | undefined) {
  if (enabled === undefined) {
    return undefined;
  }
  return enabled
    ? eq(user.twoFactorEnabled, true)
    : or(eq(user.twoFactorEnabled, false), isNull(user.twoFactorEnabled));
}

type AdminUserPatch = { isActive?: boolean; role?: string };

export function automaticMcpRevokeReason(
  patch: AdminUserPatch,
): McpTokenAutomaticRevokeReason | null {
  if (patch.isActive === false) {
    return 'admin_disabled';
  }
  if (patch.role !== undefined && patch.role !== 'admin') {
    return 'admin_role_removed';
  }
  return null;
}

type DrizzleAdminUserDirectoryDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  playEligibility: PlayEligibilityPublisher;
  mcpTokens?: McpTokenRevocation;
};

async function count(deps: DrizzleAdminUserDirectoryDeps) {
  const [r] = await deps.drizzle.db.select({ n: countRows() }).from(user);
  return Number(r?.n ?? 0);
}

async function list(
  deps: DrizzleAdminUserDirectoryDeps,
  {
    page,
    limit,
    search,
    staffOnly,
    userIds,
    status,
    twoFactorEnabled,
    sortBy,
    sortOrder,
  }: AdminUserListOptions,
) {
  const db = deps.drizzle.db;
  const where = and(
    search ? ilike(user.email, likeContains(search)) : undefined,
    staffOnly ? ne(user.role, 'player') : undefined,
    userIds ? inArray(user.id, [...userIds]) : undefined,
    status ? eq(user.isActive, status === 'active') : undefined,
    twoFactorFilter(twoFactorEnabled),
  );
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const USER_SORT_COLS = {
    createdAt: user.createdAt,
    email: user.email,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    lastLockoutAt: user.lastLockoutAt,
  } as const;
  const col =
    USER_SORT_COLS[
      sortBy === 'email' ||
      sortBy === 'name' ||
      sortBy === 'role' ||
      sortBy === 'isActive' ||
      sortBy === 'lastLockoutAt'
        ? sortBy
        : 'createdAt'
    ];
  const [rows, [{ n }]] = await Promise.all([
    db
      .select()
      .from(user)
      .where(where)
      .orderBy(dir(col), desc(user.id))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db.select({ n: countRows() }).from(user).where(where),
  ]);
  return { rows: rows.map(toRow), total: Number(n) };
}

async function get(deps: DrizzleAdminUserDirectoryDeps, id: string) {
  const [r] = await deps.drizzle.db.select().from(user).where(eq(user.id, id));
  return r ? toRow(r) : null;
}

async function lookupUsers(deps: DrizzleAdminUserDirectoryDeps, userIds: readonly string[]) {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await deps.drizzle.db
    .select()
    .from(user)
    .where(inArray(user.id, [...userIds]));
  return rows.map(toRow);
}

async function update(
  deps: DrizzleAdminUserDirectoryDeps,
  id: string,
  patch: AdminUserPatch,
  actorId: string,
  meta?: ClientMeta,
  options: Parameters<AdminUserDirectory['update']>[4] = {},
) {
  const set: Partial<typeof user.$inferInsert> = {
    ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
    ...(patch.role !== undefined ? { role: patch.role } : {}),
  };
  const ip = meta?.ip ?? null;
  const userAgent = meta?.userAgent ?? null;
  const mcpRevokeReason = automaticMcpRevokeReason(patch);

  const written = await deps.drizzle.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ isActive: user.isActive, role: user.role })
      .from(user)
      .where(eq(user.id, id))
      .for('update');
    if (!existing) {
      return null;
    }
    await options.beforeWrite?.(tx, existing);
    const [updated] = await tx.update(user).set(set).where(eq(user.id, id)).returning();
    if (!updated) {
      return null;
    }
    const sessionsEnded = patch.isActive === false ? await expireActiveSessions(tx, id) : 0;
    if (patch.isActive !== undefined && patch.isActive !== existing.isActive) {
      await deps.playEligibility.publish(tx, id);
    }
    if (mcpRevokeReason) {
      await deps.mcpTokens?.revokeAllForUser(
        { userId: id, reason: mcpRevokeReason, actorId, ip, userAgent },
        tx,
      );
    }
    const [account] =
      sessionsEnded > 0
        ? await tx.select({ playerId: player.id }).from(player).where(eq(player.userId, id))
        : [];
    return {
      wasActive: existing.isActive,
      updated,
      sessionsEnded,
      playerId: account?.playerId ?? null,
    };
  });
  if (!written) {
    return null;
  }

  if (patch.isActive !== undefined && patch.isActive !== written.wasActive) {
    if (patch.isActive) {
      deps.events.emit('identity.user.reactivated', { userId: id, actorId, ip, userAgent });
    } else {
      deps.events.emit('identity.user.deactivated', { userId: id, actorId, ip, userAgent });
    }
  }
  if (written.sessionsEnded > 0) {
    deps.events.emit('identity.sessions.revoked_all', {
      userId: id,
      playerId: written.playerId,
      actorId,
      ip,
      userAgent,
    });
  }
  return toRow(written.updated);
}

async function lookupPlayers(deps: DrizzleAdminUserDirectoryDeps, userIds: readonly string[]) {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await deps.drizzle.db
    .select(PLAYER_LOOKUP_COLUMNS)
    .from(player)
    .innerJoin(user, eq(player.userId, user.id))
    .where(and(inArray(player.userId, [...userIds]), eq(user.role, 'player')));
  return rows.map(withKycStatus);
}

async function getPlayerByUsername(deps: DrizzleAdminUserDirectoryDeps, username: string) {
  const rows = await deps.drizzle.db
    .select(PLAYER_LOOKUP_COLUMNS)
    .from(player)
    .innerJoin(user, eq(player.userId, user.id))
    .where(eq(sql`lower(${user.username})`, username.toLowerCase()))
    .limit(1);
  const [row] = rows;
  if (!row) {
    return null;
  }
  return withKycStatus(row);
}

async function findPlayerIds(
  deps: DrizzleAdminUserDirectoryDeps,
  query: string,
  limit = 1000,
  options?: PlayerIdSearchOptions,
) {
  const term = likeContains(query);
  const idConditions = UuidSchema.safeParse(query).success
    ? [eq(player.id, query), eq(player.userId, query)]
    : [];
  const conditions = options?.usernameOnly
    ? [ilike(user.username, term)]
    : [ilike(user.email, term), ilike(user.username, term), ...idConditions];
  const sortKey = sql<string>`lower(${user.username})`;
  const rows = await deps.drizzle.db
    .selectDistinct({ id: user.id, sortKey })
    .from(user)
    .leftJoin(player, eq(player.userId, user.id))
    .where(
      and(
        or(...conditions),
        options?.playerOnly ? and(eq(user.role, 'player'), isNotNull(player.id)) : undefined,
        options?.excludeUserIds?.length
          ? notInArray(user.id, [...options.excludeUserIds])
          : undefined,
      ),
    )
    .orderBy(asc(sortKey), asc(user.id))
    .limit(limit)
    .offset(options?.offset ?? 0);
  return rows.map((r) => r.id);
}

async function findUserIdsByKycStatus(
  deps: DrizzleAdminUserDirectoryDeps,
  status: KycStatus,
  limit = 1000,
) {
  const matches: KycStatus[] =
    normalizeKycStatus(status) === 'approved' ? ['approved', 'verified'] : [status];
  const rows = await deps.drizzle.db
    .select({ userId: player.userId })
    .from(player)
    .where(inArray(player.kycStatus, matches))
    .limit(limit);
  return rows.map((r) => r.userId);
}

export function createDrizzleAdminUserDirectory(deps: DrizzleAdminUserDirectoryDeps) {
  return {
    count: () => count(deps),
    list: (input: AdminUserListOptions) => list(deps, input),
    get: (id: string) => get(deps, id),
    lookupUsers: (userIds: readonly string[]) => lookupUsers(deps, userIds),
    update: (
      id: string,
      patch: AdminUserPatch,
      actorId: string,
      meta?: ClientMeta,
      options?: Parameters<AdminUserDirectory['update']>[4],
    ) => update(deps, id, patch, actorId, meta, options),
    lookupPlayers: (userIds: readonly string[]) => lookupPlayers(deps, userIds),
    getPlayerByUsername: (username: string) => getPlayerByUsername(deps, username),
    findPlayerIds: (query: string, limit?: number, options?: PlayerIdSearchOptions) =>
      findPlayerIds(deps, query, limit, options),
    findUserIdsByKycStatus: (status: KycStatus, limit?: number) =>
      findUserIdsByKycStatus(deps, status, limit),
  } satisfies AdminUserDirectory;
}

export type DrizzleAdminUserDirectory = ReturnType<typeof createDrizzleAdminUserDirectory>;

type DrizzleMailRecipientDirectoryDeps = {
  drizzle: DrizzleService;
};

async function getMailRecipient(deps: DrizzleMailRecipientDirectoryDeps, userId: string) {
  const [recipient] = await deps.drizzle.db
    .select({
      email: user.email,
      language: user.language,
      name: user.username,
      antiPhishingCode: user.antiPhishingCode,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return recipient ?? null;
}

export function createDrizzleMailRecipientDirectory(deps: DrizzleMailRecipientDirectoryDeps) {
  return {
    getMailRecipient: (userId: string) => getMailRecipient(deps, userId),
  } satisfies MailRecipientDirectory;
}

export type DrizzleMailRecipientDirectory = ReturnType<typeof createDrizzleMailRecipientDirectory>;
