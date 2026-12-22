import { gte, sql, count, eq, and, inArray, isNull, asc, desc } from 'drizzle-orm';
import {
  tagKeys as TAG_KEYS,
  DAY_MS,
  type TagKey,
  type PaginationOptions,
  type Player,
} from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import { inPopulation } from '../../adapters/player-segment-reader.service.js';
import {
  type SegmentCountsInput,
  type SegmentCounts,
  SEGMENT_MAX_LEVELS,
  type PlayerTagSortBy,
} from '../../contract/index.js';
import { tag, playerTag } from '../../schema/index.js';
import type { SegmentCountsDeps, TagDeps } from '../shared/deps.js';
import { DrizzleTx, pageToOffset } from '@openora/core/server';
import type { PlayerTagAssignMetadata } from '../../contract/player-tag-assign-metadata.js';
import { toPlayerTagWithTag } from '../shared/shared.mappers.js';

export async function getActiveTagKeys(deps: TagDeps, userIds: readonly string[], tx?: DrizzleTx) {
  const result = new Map<string, TagKey[]>();
  if (userIds.length === 0) {
    return result;
  }
  const rows = await (tx ?? deps.drizzle.db)
    .select({ userId: player.userId, key: tag.key })
    .from(player)
    .innerJoin(playerTag, and(eq(playerTag.playerId, player.id), isNull(playerTag.removedAt)))
    .innerJoin(tag, eq(tag.id, playerTag.tagId))
    .where(sql`${player.userId} = ANY(${sql.param([...userIds])}::uuid[])`);
  for (const row of rows) {
    const keys = result.get(row.userId) ?? [];
    keys.push(row.key);
    result.set(row.userId, keys);
  }
  return result;
}

export async function listActiveHoldersByTagKey(
  deps: TagDeps,
  tagKey: TagKey,
): Promise<{ userId: string; playerId: string; assignMetadata: PlayerTagAssignMetadata | null }[]> {
  const rows = await deps.drizzle.db
    .select({
      userId: player.userId,
      playerId: playerTag.playerId,
      assignMetadata: playerTag.assignMetadata,
    })
    .from(playerTag)
    .innerJoin(tag, eq(playerTag.tagId, tag.id))
    .innerJoin(player, eq(player.id, playerTag.playerId))
    .where(and(eq(tag.key, tagKey), isNull(playerTag.removedAt)));
  return rows.map((r) => ({ ...r, assignMetadata: r.assignMetadata ?? null }));
}

export async function listPlayerTags(
  deps: TagDeps,
  {
    playerId,
    includeRemoved = false,
    page,
    limit,
    sortBy,
    sortOrder,
  }: PaginationOptions<{ playerId: Player['id']; includeRemoved?: boolean }, PlayerTagSortBy>,
) {
  const where = includeRemoved
    ? eq(playerTag.playerId, playerId)
    : and(eq(playerTag.playerId, playerId), isNull(playerTag.removedAt));
  const db = deps.drizzle.db;
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const TAG_SORT_COLS = {
    createdAt: playerTag.createdAt,
    assignActor: playerTag.assignActor,
  } as const;
  const tagSortCol = TAG_SORT_COLS[sortBy ?? 'createdAt'];
  const [rows, [{ n }]] = await Promise.all([
    db
      .select({
        pt: playerTag,
        tagKey: tag.key,
      })
      .from(playerTag)
      .innerJoin(tag, eq(playerTag.tagId, tag.id))
      .where(where)
      .orderBy(sql`(${playerTag.removedAt} is not null)`, dir(tagSortCol), desc(playerTag.id))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db.select({ n: count() }).from(playerTag).where(where),
  ]);
  return {
    items: rows.map((r) => toPlayerTagWithTag(r.pt, r.tagKey)),
    total: Number(n),
    page,
    limit,
  };
}

export async function countSegments(
  deps: SegmentCountsDeps,
  { tagKeys = [...TAG_KEYS], windowDays }: SegmentCountsInput,
  now = new Date(),
): Promise<SegmentCounts> {
  const db = deps.drizzle.db;
  const seen = gte(player.lastSeenAt, new Date(now.getTime() - windowDays * DAY_MS));
  const players = sql<number>`count(distinct ${player.id})`.mapWith(Number);
  const seenPlayers = sql<number>`count(distinct ${player.id}) filter (where ${seen})`.mapWith(
    Number,
  );
  const [[population], tagRows, levelRows] = await Promise.all([
    db
      .select({ players: count(), seenInWindow: seenPlayers })
      .from(player)
      .innerJoin(user, eq(user.id, player.userId))
      .where(inPopulation()),
    db
      .select({ tag: tag.key, players, seenInWindow: seenPlayers })
      .from(playerTag)
      .innerJoin(tag, eq(tag.id, playerTag.tagId))
      .innerJoin(player, eq(player.id, playerTag.playerId))
      .innerJoin(user, eq(user.id, player.userId))
      .where(and(inArray(tag.key, tagKeys), isNull(playerTag.removedAt), inPopulation()))
      .groupBy(tag.key),
    db
      .select({ level: player.level, players, seenInWindow: seenPlayers })
      .from(player)
      .innerJoin(user, eq(user.id, player.userId))
      .where(inPopulation())
      .groupBy(player.level)
      .orderBy(asc(player.level))
      .limit(SEGMENT_MAX_LEVELS + 1),
  ]);
  const byTag = new Map(tagRows.map((row) => [row.tag, row]));
  return {
    windowDays,
    population: {
      players: Number(population?.players ?? 0),
      seenInWindow: population?.seenInWindow ?? 0,
    },
    tags: tagKeys.map((key) => ({
      tag: key,
      players: byTag.get(key)?.players ?? 0,
      seenInWindow: byTag.get(key)?.seenInWindow ?? 0,
    })),
    levels: levelRows.slice(0, SEGMENT_MAX_LEVELS),
    truncated: levelRows.length > SEGMENT_MAX_LEVELS,
  };
}
