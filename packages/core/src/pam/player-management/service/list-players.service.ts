import { sql, eq, and, isNull, inArray, or, ilike, asc, desc, count } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  normalizeKycStatus,
  type AdminGameReporting,
  type AdminUserDirectory,
  type ChatBlockReader,
  type ExchangeRateReader,
  type KycStatus,
  type PaginationOptions,
  type Player,
  type PlayerSortBy,
  type PlayerStatus,
  type SessionCommands,
  type TagKey,
  type User,
  type UserCommands,
  type WalletReader,
} from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import { tag, playerTag } from '@openora/core/pam/schema/tag';
import {
  findOneOrThrow,
  pageToOffset,
  type DrizzleDb,
  type DrizzleService,
  type EventBus,
} from '@openora/core/server';
import { toPlayer, fetchIdentityByUserId } from '../../shared/player-mapper.js';
import { PlayerNotFoundError } from './player-management.errors.js';

export type PlayerDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  userDirectory: AdminUserDirectory;
  gameReporting: AdminGameReporting;
  blockReader: ChatBlockReader;
  sessionCommands: SessionCommands;
  userCommands: UserCommands;
  walletReader: WalletReader;
  rates?: ExchangeRateReader;
};

type PlayerListFilters = {
  search?: string;
  status?: PlayerStatus;
  kycStatus?: KycStatus;
  tags?: TagKey[];
  accountManagerId?: User['id'];
};

const accountManager = alias(user, 'account_manager');

const PLAYER_SORT_COLUMNS = {
  createdAt: player.createdAt,
  username: sql`lower(${user.username})`,
  status: player.status,
  kycStatus: player.kycStatus,
  totalWagered: player.totalWagered,
  totalDeposits: player.totalDeposits,
  lastSeenAt: player.lastSeenAt,
  level: player.level,
};

const playersWithTags = (db: DrizzleDb) =>
  db
    .select({
      player,
      email: user.email,
      username: user.username,
      accountManager: {
        userId: accountManager.id,
        name: accountManager.name,
        isActive: accountManager.isActive,
      },
      tags: sql<
        string[]
      >`coalesce(array_agg(${tag.key}::text) filter (where ${tag.key} is not null), '{}'::text[])`,
    })
    .from(player)
    .leftJoin(user, eq(user.id, player.userId))
    .leftJoin(playerTag, and(eq(playerTag.playerId, player.id), isNull(playerTag.removedAt)))
    .leftJoin(tag, eq(tag.id, playerTag.tagId))
    .leftJoin(accountManager, eq(accountManager.id, player.accountManagerId))
    .groupBy(
      player.id,
      user.email,
      user.username,
      accountManager.id,
      accountManager.name,
      accountManager.isActive,
    );

const toTaggedPlayer = (row: Awaited<ReturnType<typeof playersWithTags>>[number]) => ({
  ...toPlayer(row.player, row.email ?? '', row.username ?? ''),
  tags: row.tags as TagKey[],
  accountManager: row.accountManager,
});

function toPlayerListWhere(
  db: DrizzleDb,
  { search, status, kycStatus, tags, accountManagerId }: PlayerListFilters,
) {
  const conditions = [];
  if (status) {
    conditions.push(eq(player.status, status));
  }
  if (kycStatus) {
    conditions.push(
      normalizeKycStatus(kycStatus) === 'approved'
        ? inArray(player.kycStatus, ['approved', 'verified'])
        : eq(player.kycStatus, kycStatus),
    );
  }
  if (search) {
    conditions.push(
      or(
        ilike(user.username, `%${search}%`),
        ilike(sql`${player.userId}::text`, search),
        ilike(sql`${player.id}::text`, search),
        ilike(user.email, `%${search}%`),
      ),
    );
  }
  if (accountManagerId) {
    conditions.push(eq(player.accountManagerId, accountManagerId));
  }
  if (tags && tags.length > 0) {
    conditions.push(
      inArray(
        player.id,
        db
          .select({ id: playerTag.playerId })
          .from(playerTag)
          .innerJoin(tag, eq(playerTag.tagId, tag.id))
          .where(and(inArray(tag.key, tags), isNull(playerTag.removedAt))),
      ),
    );
  }
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listPlayers(
  deps: PlayerDeps,
  {
    page,
    limit,
    sortBy,
    sortOrder,
    ...filters
  }: PaginationOptions<PlayerListFilters, PlayerSortBy>,
) {
  const db = deps.drizzle.db;
  const where = toPlayerListWhere(db, filters);
  const [rows, [{ n }]] = await Promise.all([
    playersWithTags(db)
      .where(where)
      .orderBy(
        ((sortOrder ?? 'desc') === 'asc' ? asc : desc)(PLAYER_SORT_COLUMNS[sortBy ?? 'createdAt']),
        desc(player.id),
      )
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db.select({ n: count() }).from(player).leftJoin(user, eq(user.id, player.userId)).where(where),
  ]);
  return { items: rows.map(toTaggedPlayer), total: Number(n), page, limit };
}

export async function getPlayer(deps: PlayerDeps, playerId: Player['id']) {
  const row = findOneOrThrow(
    await playersWithTags(deps.drizzle.db).where(eq(player.id, playerId)),
    new PlayerNotFoundError(playerId),
  );
  return toTaggedPlayer(row);
}

export async function getPlayerByUserId(deps: PlayerDeps, userId: User['id']) {
  const record = findOneOrThrow(
    await deps.drizzle.db.select().from(player).where(eq(player.userId, userId)),
    new PlayerNotFoundError(userId),
  );
  const identity = await fetchIdentityByUserId(deps.drizzle.db, record.userId);
  return toPlayer(record, identity?.email ?? '', identity?.username ?? '');
}
