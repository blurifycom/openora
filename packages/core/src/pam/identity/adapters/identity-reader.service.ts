import { createLogger, DrizzleService, type DrizzleTx } from '@openora/core/server';
import type {
  IdentityReader,
  KycStatus,
  LeaderboardName,
  Player,
  PlayerFacts,
  User,
  UserContact,
} from '@openora/core/contracts';
import { and, eq, exists, inArray, isNull, lt, max, ne, or, sql, SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { session, user } from '../schema/index.js';
import { player } from '@openora/core/pam/schema/profile';

const logger = createLogger('identity-reader');

type IdentityReaderServiceDeps = {
  drizzle: DrizzleService;
};

async function getLastLoginAt(
  deps: IdentityReaderServiceDeps,
  userId: User['id'],
): Promise<Date | null> {
  const [row] = await deps.drizzle.db
    .select({ lastAt: max(session.createdAt) })
    .from(session)
    .where(eq(session.userId, userId));
  return row?.lastAt ?? null;
}

async function getPlayerIdsInactiveSince(
  deps: IdentityReaderServiceDeps,
  sinceDate: Date,
): Promise<User['id'][]> {
  const lastSessionPerUser = deps.drizzle.db
    .select({
      userId: session.userId,
      lastAt: new SQL.Aliased<Date | null>(max(session.createdAt), 'last_at'),
    })
    .from(session)
    .groupBy(session.userId)
    .as('s');

  const rows = await deps.drizzle.db
    .select({ userId: user.id })
    .from(user)
    .leftJoin(lastSessionPerUser, eq(user.id, lastSessionPerUser.userId))
    .where(
      and(
        eq(user.role, 'player'),
        or(
          and(isNull(lastSessionPerUser.lastAt), lt(user.createdAt, sinceDate)),
          lt(lastSessionPerUser.lastAt, sinceDate),
        ),
      ),
    );
  return rows.map((r) => r.userId);
}

async function getPlayerIdByUserId(
  deps: IdentityReaderServiceDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<Player['id'] | null> {
  const db = tx === undefined ? deps.drizzle.db : (tx as DrizzleTx);
  const [row] = await db
    .select({ id: player.id })
    .from(player)
    .where(eq(player.userId, userId))
    .limit(1);
  return row?.id ?? null;
}

async function getPlayerDateOfBirthByUserId(
  deps: IdentityReaderServiceDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<string | null> {
  const db = tx === undefined ? deps.drizzle.db : (tx as DrizzleTx);
  const [row] = await db
    .select({ dateOfBirth: player.dateOfBirth })
    .from(player)
    .where(eq(player.userId, userId))
    .limit(1);
  return row?.dateOfBirth ?? null;
}

async function getUserIdByPlayerId(
  deps: IdentityReaderServiceDeps,
  playerId: Player['id'],
): Promise<User['id'] | null> {
  const [row] = await deps.drizzle.db
    .select({ userId: player.userId })
    .from(player)
    .where(eq(player.id, playerId))
    .limit(1);
  return row?.userId ?? null;
}

async function getUserIdsByPlayerIds(
  deps: IdentityReaderServiceDeps,
  playerIds: readonly Player['id'][],
): Promise<Map<Player['id'], User['id']>> {
  if (playerIds.length === 0) {
    return new Map();
  }
  const rows = await deps.drizzle.db
    .select({ id: player.id, userId: player.userId })
    .from(player)
    .where(sql`${player.id} = ANY(${sql.param([...playerIds])}::uuid[])`);
  return new Map(rows.map((row) => [row.id, row.userId]));
}

async function getPlayerIdsByUserIds(
  deps: IdentityReaderServiceDeps,
  userIds: readonly User['id'][],
): Promise<Map<User['id'], Player['id']>> {
  if (userIds.length === 0) {
    return new Map();
  }
  const rows = await deps.drizzle.db
    .select({ userId: player.userId, id: player.id })
    .from(player)
    .where(sql`${player.userId} = ANY(${sql.param([...userIds])}::uuid[])`);
  return new Map(rows.map((row) => [row.userId, row.id]));
}

async function getLeaderboardNames(
  deps: IdentityReaderServiceDeps,
  userIds: readonly User['id'][],
): Promise<Map<User['id'], LeaderboardName>> {
  if (userIds.length === 0) {
    return new Map();
  }
  const rows = await deps.drizzle.db
    .select({
      userId: user.id,
      username: user.username,
      hideUsername: player.hideUsernameOnLeaderboards,
    })
    .from(user)
    .leftJoin(player, eq(player.userId, user.id))
    .where(sql`${user.id} = ANY(${sql.param([...userIds])}::uuid[])`);
  return new Map(
    rows.map((row) => [
      row.userId,
      { username: row.username, hideUsername: row.hideUsername ?? false },
    ]),
  );
}

async function getUserContacts(
  deps: IdentityReaderServiceDeps,
  userIds: readonly User['id'][],
): Promise<Map<User['id'], UserContact>> {
  if (userIds.length === 0) {
    return new Map();
  }
  const rows = await deps.drizzle.db
    .select({ userId: user.id, name: user.name, email: user.email })
    .from(user)
    .where(sql`${user.id} = ANY(${sql.param([...userIds])}::uuid[])`);
  return new Map(rows.map(({ userId, ...contact }) => [userId, contact]));
}

async function getPlayerFacts(
  deps: IdentityReaderServiceDeps,
  userIds: readonly User['id'][],
): Promise<Map<User['id'], PlayerFacts>> {
  if (userIds.length === 0) {
    return new Map();
  }
  const rows = await deps.drizzle.db
    .select({
      userId: user.id,
      country: player.country,
      firstName: player.firstName,
      lastName: player.lastName,
      preferredLanguage: user.language,
    })
    .from(user)
    .leftJoin(player, eq(player.userId, user.id))
    .where(sql`${user.id} = ANY(${sql.param([...userIds])}::uuid[])`);
  return new Map(rows.map(({ userId, ...facts }) => [userId, facts]));
}

async function getPlayerIdByUserIdSafe(
  deps: IdentityReaderServiceDeps,
  userId: User['id'],
): Promise<Player['id'] | null> {
  try {
    return await getPlayerIdByUserId(deps, userId);
  } catch (err) {
    logger.warn({ err, userId }, 'player id lookup failed for event enrichment');
    return null;
  }
}

async function getPlayerIdsByUserIdsSafe(
  deps: IdentityReaderServiceDeps,
  userIds: User['id'][],
): Promise<Map<User['id'], Player['id'] | null>> {
  const result = new Map<User['id'], Player['id'] | null>(userIds.map((id) => [id, null]));
  if (userIds.length === 0) {
    return result;
  }
  try {
    const rows = await deps.drizzle.db
      .select({ userId: player.userId, id: player.id })
      .from(player)
      .where(inArray(player.userId, userIds));
    for (const row of rows) {
      result.set(row.userId, row.id);
    }
  } catch (err) {
    logger.warn({ err, userIds }, 'batched player id lookup failed for event enrichment');
  }
  return result;
}

async function getPlayerKycStatusByUserId(
  deps: IdentityReaderServiceDeps,
  userId: User['id'],
): Promise<KycStatus | null> {
  const [row] = await deps.drizzle.db
    .select({ kycStatus: player.kycStatus })
    .from(player)
    .where(eq(player.userId, userId))
    .limit(1);
  return row?.kycStatus ?? null;
}

async function getPlayerUserIdsSharingLoginIp(
  deps: IdentityReaderServiceDeps,
  userId: User['id'],
  ipAddress: string,
): Promise<User['id'][]> {
  const caller = alias(user, 'caller');
  const rows = await deps.drizzle.db
    .select({ userId: user.id })
    .from(session)
    .innerJoin(user, eq(session.userId, user.id))
    .innerJoin(player, eq(player.userId, user.id))
    .where(
      and(
        eq(session.ipAddress, ipAddress),
        ne(user.id, userId),
        eq(user.role, 'player'),
        exists(
          deps.drizzle.db
            .select({ id: caller.id })
            .from(caller)
            .where(and(eq(caller.id, userId), eq(caller.role, 'player'))),
        ),
      ),
    )
    .groupBy(user.id);
  return rows.map((r) => r.userId);
}

async function canReceiveLoginWithdrawalAlerts(
  deps: IdentityReaderServiceDeps,
  userId: User['id'],
): Promise<boolean> {
  const [row] = await deps.drizzle.db
    .select({ enabled: user.loginWithdrawalAlertsEnabled, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row?.enabled === true && row.emailVerified === true;
}

export function createIdentityReaderService(deps: IdentityReaderServiceDeps) {
  return {
    getLastLoginAt: (userId: User['id']) => getLastLoginAt(deps, userId),
    getPlayerIdsInactiveSince: (sinceDate: Date) => getPlayerIdsInactiveSince(deps, sinceDate),
    getPlayerIdByUserId: (userId: User['id'], tx?: unknown) =>
      getPlayerIdByUserId(deps, userId, tx),
    getPlayerDateOfBirthByUserId: (userId: User['id'], tx?: unknown) =>
      getPlayerDateOfBirthByUserId(deps, userId, tx),
    getUserIdByPlayerId: (playerId: Player['id']) => getUserIdByPlayerId(deps, playerId),
    getUserIdsByPlayerIds: (playerIds: readonly Player['id'][]) =>
      getUserIdsByPlayerIds(deps, playerIds),
    getPlayerIdsByUserIds: (userIds: readonly User['id'][]) => getPlayerIdsByUserIds(deps, userIds),
    getLeaderboardNames: (userIds: readonly User['id'][]) => getLeaderboardNames(deps, userIds),
    getUserContacts: (userIds: readonly User['id'][]) => getUserContacts(deps, userIds),
    getPlayerFacts: (userIds: readonly User['id'][]) => getPlayerFacts(deps, userIds),
    getPlayerIdByUserIdSafe: (userId: User['id']) => getPlayerIdByUserIdSafe(deps, userId),
    getPlayerIdsByUserIdsSafe: (userIds: User['id'][]) => getPlayerIdsByUserIdsSafe(deps, userIds),
    getPlayerKycStatusByUserId: (userId: User['id']) => getPlayerKycStatusByUserId(deps, userId),
    getPlayerUserIdsSharingLoginIp: (userId: User['id'], ipAddress: string) =>
      getPlayerUserIdsSharingLoginIp(deps, userId, ipAddress),
    canReceiveLoginWithdrawalAlerts: (userId: User['id']) =>
      canReceiveLoginWithdrawalAlerts(deps, userId),
  } satisfies IdentityReader;
}

export type IdentityReaderService = ReturnType<typeof createIdentityReaderService>;
