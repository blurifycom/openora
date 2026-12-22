import { eq, and, isNull } from 'drizzle-orm';
import type { TagKey, Player } from '@openora/core/contracts';
import { DrizzleTx, findOneOrThrow, type DrizzleDb } from '@openora/core/server';
import { tag, type Tag, playerTag } from '../../schema/index.js';
import { toTag } from './shared.mappers.js';
import { TagNotFoundError } from './shared.errors.js';

export async function findTagByKeyOrThrow(tagKey: TagKey, trx: DrizzleTx) {
  const results = await trx.select().from(tag).where(eq(tag.key, tagKey)).limit(1);
  return toTag(findOneOrThrow(results, new TagNotFoundError(tagKey)));
}

export function findActiveAssignment(trx: DrizzleTx, tagId: Tag['id'], playerId: Player['id']) {
  return trx
    .select()
    .from(playerTag)
    .where(
      and(
        eq(playerTag.tagId, tagId),
        eq(playerTag.playerId, playerId),
        isNull(playerTag.removedAt),
      ),
    )
    .limit(1)
    .for('update');
}

export function findActiveAssignmentByKey(
  db: DrizzleDb | DrizzleTx,
  playerId: Player['id'],
  tagKey: TagKey,
) {
  return db
    .select({ id: playerTag.id })
    .from(playerTag)
    .innerJoin(tag, eq(tag.id, playerTag.tagId))
    .where(and(eq(playerTag.playerId, playerId), eq(tag.key, tagKey), isNull(playerTag.removedAt)))
    .limit(1);
}
