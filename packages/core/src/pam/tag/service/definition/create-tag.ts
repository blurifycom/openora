import { eq, notInArray, and, isNull, asc } from 'drizzle-orm';
import { mapDbError } from '@openora/core/common/errors';
import { CreateTagInput, type User, DeleteTagInput, type Player } from '@openora/core/contracts';
import { pgErrorCode } from '@openora/core/server';
import { tag, playerTag } from '../../schema/index.js';
import type { TagDeps } from '../shared/deps.js';
import { TagNotFoundError } from '../shared/shared.errors.js';
import { toTag } from '../shared/shared.mappers.js';
import { TagKeyConflictError, TagInUseError } from './definition.errors.js';

export async function createTag(deps: TagDeps, args: CreateTagInput, actorId: User['id']) {
  try {
    const db = deps.drizzle.db;
    const [created] = await db.insert(tag).values(args).returning();
    const result = toTag(created);
    void deps.event.emit('tag.created', { key: result.key, isSticky: result.isSticky, actorId });
    return result;
  } catch (e) {
    if (pgErrorCode(e) === '23505') {
      throw new TagKeyConflictError();
    }
    mapDbError(e);
  }
}

export async function deleteTag(deps: TagDeps, args: DeleteTagInput, actorId: User['id']) {
  try {
    const db = deps.drizzle.db;
    const deleted = await db.delete(tag).where(eq(tag.key, args.key)).returning();
    if (deleted.length === 0) {
      throw new TagNotFoundError(args.key);
    }
    void deps.event.emit('tag.deleted', { key: args.key, actorId });
    return true;
  } catch (e) {
    if (pgErrorCode(e) === '23503') {
      throw new TagInUseError();
    }
    mapDbError(e);
  }
}

export async function listAssignableTags(deps: TagDeps, playerId: Player['id']) {
  const db = deps.drizzle.db;
  const rows = await db
    .select()
    .from(tag)
    .where(
      notInArray(
        tag.id,
        db
          .select({ tagId: playerTag.tagId })
          .from(playerTag)
          .where(and(eq(playerTag.playerId, playerId), isNull(playerTag.removedAt))),
      ),
    )
    .orderBy(asc(tag.key));
  return rows.map(toTag);
}
