import { and, ilike, eq, asc, count, ne } from 'drizzle-orm';
import {
  likeContains,
  pageToOffset,
  findOneOrThrow,
  isUniqueConstraintViolation,
} from '@openora/core/server';
import type { CatalogActor } from '../../../shared/game-catalog.js';
import type {
  ListAdminTagsInput,
  CreateGameTagInput,
  UpdateGameTagInput,
} from '../../contract/index.js';
import { gameTag, type GameTag, gameTagGame } from '../../schema/index.js';
import type { GameTagDeps } from '../shared/deps.js';
import { GameTagNotFoundError } from '../shared/shared.errors.js';
import { GameTagNameTakenError, GameTagSystemDeletionError } from './tag.errors.js';
import { toGameTagDetail, toGameTagEventSnapshot } from './tag.mappers.js';

export async function listGameTagsAdmin(
  deps: GameTagDeps,
  { page, limit, q, type, visibility }: ListAdminTagsInput,
) {
  const where = and(
    q ? ilike(gameTag.name, likeContains(q)) : undefined,
    type ? eq(gameTag.type, type) : undefined,
    visibility ? eq(gameTag.visibility, visibility) : undefined,
  );

  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(gameTag)
      .where(where)
      .orderBy(asc(gameTag.name))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(gameTag).where(where),
  ]);

  return { items: rows.map(toGameTagDetail), total: Number(n), page, limit };
}

export async function getGameTag(deps: GameTagDeps, id: GameTag['id']) {
  const record = findOneOrThrow(
    await deps.drizzle.db.select().from(gameTag).where(eq(gameTag.id, id)).limit(1),
    new GameTagNotFoundError(id),
  );

  return toGameTagDetail(record);
}

export async function createGameTag(
  deps: GameTagDeps,
  {
    name,
    visibility = 'invisible',
    metadata = null,
    actorId,
    ip,
    userAgent,
  }: CreateGameTagInput & CatalogActor,
) {
  let record: typeof gameTag.$inferSelect;

  try {
    record = await deps.drizzle.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: gameTag.id })
        .from(gameTag)
        .where(eq(gameTag.name, name))
        .limit(1);
      if (existing) {
        throw new GameTagNameTakenError();
      }
      const [created] = await tx.insert(gameTag).values({ name, visibility, metadata }).returning();
      await deps.events.emitInTransaction(tx, 'gaming.tag.created', {
        tagId: created.id,
        ...toGameTagEventSnapshot(created),
        actorId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      return created;
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) {
      throw new GameTagNameTakenError();
    }
    throw error;
  }

  return toGameTagDetail(record);
}

export async function updateGameTag(
  deps: GameTagDeps,
  { id, actorId, ip, userAgent, ...patchInput }: UpdateGameTagInput & CatalogActor,
) {
  const hasChanges = Object.values(patchInput).some((value) => value !== undefined);

  if (!hasChanges) {
    return getGameTag(deps, id);
  }

  const { updated } = await deps.drizzle.db
    .transaction(async (tx) => {
      const existing = findOneOrThrow(
        await tx.select().from(gameTag).where(eq(gameTag.id, id)).for('update'),
        new GameTagNotFoundError(id),
      );

      if (patchInput.name !== undefined && patchInput.name !== existing.name) {
        const [clash] = await tx
          .select({ id: gameTag.id })
          .from(gameTag)
          .where(and(eq(gameTag.name, patchInput.name), ne(gameTag.id, id)))
          .limit(1);
        if (clash) {
          throw new GameTagNameTakenError();
        }
      }

      const updated = findOneOrThrow(
        await tx.update(gameTag).set(patchInput).where(eq(gameTag.id, id)).returning(),
        new GameTagNotFoundError(id),
      );

      await deps.events.emitInTransaction(tx, 'gaming.tag.updated', {
        tagId: updated.id,
        actorId,
        before: toGameTagEventSnapshot(existing),
        after: toGameTagEventSnapshot(updated),
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      return { updated };
    })
    .catch((error: unknown) => {
      if (isUniqueConstraintViolation(error)) {
        throw new GameTagNameTakenError();
      }

      throw error;
    });

  return toGameTagDetail(updated);
}

export async function deleteGameTag(
  deps: GameTagDeps,
  { id, actorId, ip, userAgent }: { id: GameTag['id'] } & CatalogActor,
) {
  await deps.drizzle.db.transaction(async (tx) => {
    const existing = findOneOrThrow(
      await tx.select().from(gameTag).where(eq(gameTag.id, id)).for('update'),
      new GameTagNotFoundError(id),
    );

    if (existing.type !== 'custom') {
      throw new GameTagSystemDeletionError();
    }

    const affectedLinks = await tx
      .select({ gameId: gameTagGame.gameId })
      .from(gameTagGame)
      .where(eq(gameTagGame.tagId, id));

    const deleted = findOneOrThrow(
      await tx.delete(gameTag).where(eq(gameTag.id, id)).returning(),
      new GameTagNotFoundError(id),
    );

    await deps.events.emitInTransaction(tx, 'gaming.tag.deleted', {
      tagId: deleted.id,
      actorId,
      before: toGameTagEventSnapshot(deleted),
      after: { deleted: true, affectedGameIds: affectedLinks.map((link) => link.gameId) },
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
  });

  return true;
}
