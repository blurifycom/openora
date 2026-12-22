import { type DomainEventPayload } from '@openora/core/contracts';
import { eq, asc, and, ne, inArray } from 'drizzle-orm';
import { isAllowedHost } from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow, uniqueConstraintName } from '@openora/core/server';
import {
  type CatalogActor,
  isUnreviewed,
  markCategoriesRankDirty,
  categoryRankTriggerIds,
} from '../../../shared/game-catalog.js';
import type { UpdateGameInput } from '../../contract/index.js';
import {
  type Game,
  gameCategoryGame,
  gameTagGame,
  game,
  gameProvider,
  gameProviderAggregatorMapping,
  gameCategory,
  gameTag,
} from '../../schema/index.js';
import { diffMembership } from '../category/apply-membership-diff.js';
import {
  GameCategoryRuleManagedError,
  GameCategoryNotFoundError,
  GameTagNotFoundError,
  GameNotFoundError,
} from '../shared/shared.errors.js';
import { GameProviderNotFoundError } from '../provider/provider.errors.js';
import { emitLedgerGames } from '../shared/apply-ledger-games.js';
import type { GamingDeps } from '../shared/deps.js';
import {
  GameThumbnailHostNotAllowedError,
  GameAggregatorNotMappedError,
  GameSlugTakenError,
} from './catalog.errors.js';
import { getAdminGame } from './get-game.js';

async function gameAuditSnapshot(tx: DrizzleTx, row: Game) {
  const [links, tagLinks] = await Promise.all([
    tx
      .select({ categoryId: gameCategoryGame.categoryId })
      .from(gameCategoryGame)
      .where(eq(gameCategoryGame.gameId, row.id))
      .orderBy(asc(gameCategoryGame.categoryId)),
    tx
      .select({ tagId: gameTagGame.tagId })
      .from(gameTagGame)
      .where(eq(gameTagGame.gameId, row.id))
      .orderBy(asc(gameTagGame.tagId)),
  ]);
  return {
    slug: row.slug,
    name: row.name,
    providerId: row.providerId,
    aggregator: row.aggregator,
    thumbnailUrl: row.thumbnailUrl,
    customThumbnailUrl: row.customThumbnailUrl,
    isActive: row.isActive,
    categoryIds: links.map((link) => link.categoryId),
    tagIds: tagLinks.map((link) => link.tagId),
    metadata: row.metadata ?? null,
  };
}

function assertThumbnailAllowed(url: string | null | undefined, allowed: readonly string[]) {
  if (url === undefined || url === null) {
    return;
  }
  const host = new URL(url).hostname;
  if (!isAllowedHost(host, allowed)) {
    throw new GameThumbnailHostNotAllowedError(host);
  }
}

async function assertAggregatorMapped(
  tx: DrizzleTx,
  beforeRow: typeof game.$inferSelect,
  { providerId, aggregator }: Pick<UpdateGameInput, 'providerId' | 'aggregator'>,
) {
  if (providerId === undefined && aggregator === undefined) {
    return;
  }
  const nextProviderId = providerId ?? beforeRow.providerId;
  const nextAggregator = aggregator ?? beforeRow.aggregator;
  findOneOrThrow(
    await tx
      .select({ id: gameProvider.id })
      .from(gameProvider)
      .where(eq(gameProvider.id, nextProviderId))
      .limit(1)
      .for('share'),
    new GameProviderNotFoundError(nextProviderId),
  );
  const [mapping] = await tx
    .select({ id: gameProviderAggregatorMapping.id })
    .from(gameProviderAggregatorMapping)
    .where(
      and(
        eq(gameProviderAggregatorMapping.providerId, nextProviderId),
        eq(gameProviderAggregatorMapping.aggregator, nextAggregator),
      ),
    )
    .limit(1);
  if (!mapping) {
    throw new GameAggregatorNotMappedError(nextProviderId, nextAggregator);
  }
}

async function assertCategoriesAssignable(
  tx: DrizzleTx,
  categoryIds: string[],
  diff: { toAdd: string[]; toRemove: string[] },
) {
  const lookupIds = [...new Set([...categoryIds, ...diff.toRemove])].toSorted();
  const rows =
    lookupIds.length > 0
      ? await tx
          .select({ id: gameCategory.id, membershipMode: gameCategory.membershipMode })
          .from(gameCategory)
          .where(inArray(gameCategory.id, lookupIds))
          .orderBy(asc(gameCategory.id))
          .for('key share')
      : [];
  const modeById = new Map(rows.map((r) => [r.id, r.membershipMode]));
  const missing = categoryIds.find((categoryId) => !modeById.has(categoryId));
  if (missing) {
    throw new GameCategoryNotFoundError(missing);
  }
  const ruleManaged = [...diff.toAdd, ...diff.toRemove].find(
    (categoryId) => modeById.get(categoryId) === 'rule',
  );
  if (ruleManaged) {
    throw new GameCategoryRuleManagedError(ruleManaged);
  }
}

async function assertTagsExist(tx: DrizzleTx, tagIds: string[]) {
  const rows =
    tagIds.length > 0
      ? await tx
          .select({ id: gameTag.id })
          .from(gameTag)
          .where(inArray(gameTag.id, tagIds))
          .for('key share')
      : [];
  const found = new Set(rows.map((r) => r.id));
  const missing = tagIds.find((tagId) => !found.has(tagId));
  if (missing) {
    throw new GameTagNotFoundError(missing);
  }
}

async function replaceGameLinks(
  tx: DrizzleTx,
  id: string,
  categoryDiff: { toAdd: string[]; toRemove: string[] },
  tagIds: string[] | undefined,
) {
  if (categoryDiff.toRemove.length > 0) {
    await tx
      .delete(gameCategoryGame)
      .where(
        and(
          eq(gameCategoryGame.gameId, id),
          inArray(gameCategoryGame.categoryId, categoryDiff.toRemove),
        ),
      );
  }
  if (categoryDiff.toAdd.length > 0) {
    await tx
      .insert(gameCategoryGame)
      .values(categoryDiff.toAdd.map((categoryId) => ({ gameId: id, categoryId })));
  }
  if (tagIds !== undefined) {
    await tx.delete(gameTagGame).where(eq(gameTagGame.gameId, id));
    if (tagIds.length > 0) {
      await tx.insert(gameTagGame).values(tagIds.map((tagId) => ({ gameId: id, tagId })));
    }
  }
}

function markUpdatedGameRankDirty(
  tx: DrizzleTx,
  {
    beforeRow,
    patch,
    categoryIds,
    nextCategoryIds,
  }: {
    beforeRow: typeof game.$inferSelect;
    patch: Partial<typeof game.$inferInsert>;
    categoryIds: string[];
    nextCategoryIds: string[];
  },
) {
  return markCategoriesRankDirty(
    tx,
    categoryRankTriggerIds(
      {
        name: beforeRow.name,
        isActive: beforeRow.isActive,
        providerId: beforeRow.providerId,
        categoryIds,
      },
      {
        name: patch.name ?? beforeRow.name,
        providerId: patch.providerId ?? beforeRow.providerId,
        isActive: patch.isActive ?? beforeRow.isActive,
        categoryIds: nextCategoryIds,
      },
    ),
  );
}

async function emitGameUpdated(
  events: GamingDeps['events'],
  tx: DrizzleTx,
  {
    change,
    approvedFrom,
  }: {
    change: DomainEventPayload<'gaming.game.updated'>;
    approvedFrom: 'pending' | 'declined' | null;
  },
) {
  await events.emitInTransaction(tx, 'gaming.game.updated', change);
  if (approvedFrom) {
    await events.emitInTransaction(tx, 'gaming.games.reviewed', {
      actorId: change.actorId,
      decision: 'approve',
      previousStatus: approvedFrom,
      gameIds: [change.gameId],
      ip: change.ip,
      userAgent: change.userAgent,
    });
  }
}

export async function updateGame(
  deps: GamingDeps,
  {
    id: requestedId,
    categoryIds,
    tagIds,
    actorId,
    ip,
    userAgent,
    ...patchInput
  }: UpdateGameInput & CatalogActor,
) {
  const id = requestedId.toLowerCase();
  assertThumbnailAllowed(patchInput.customThumbnailUrl, deps.allowedThumbnailHosts);
  const uniqueCategoryIds = categoryIds === undefined ? undefined : [...new Set(categoryIds)];
  const uniqueTagIds = tagIds === undefined ? undefined : [...new Set(tagIds)];
  const patch: Partial<typeof game.$inferInsert> = { ...patchInput };
  const hasScalarChanges = Object.values(patch).some((value) => value !== undefined);
  if (!hasScalarChanges && uniqueCategoryIds === undefined && uniqueTagIds === undefined) {
    return getAdminGame(deps, id);
  }
  await deps.drizzle.db
    .transaction(async (tx) => {
      const beforeRow = findOneOrThrow(
        await tx.select().from(game).where(eq(game.id, id)).limit(1).for('update'),
        new GameNotFoundError(id),
      );
      const before = await gameAuditSnapshot(tx, beforeRow);
      const approvedFrom =
        patch.isActive === true && isUnreviewed(beforeRow.reviewStatus)
          ? beforeRow.reviewStatus
          : null;
      await assertAggregatorMapped(tx, beforeRow, patchInput);
      if (patchInput.slug !== undefined) {
        const [clash] = await tx
          .select({ id: game.id })
          .from(game)
          .where(and(eq(game.slug, patchInput.slug), ne(game.id, id)))
          .limit(1);
        if (clash) {
          throw new GameSlugTakenError();
        }
      }
      const categoryDiff =
        uniqueCategoryIds === undefined
          ? { toAdd: [], toRemove: [] }
          : diffMembership(before.categoryIds, uniqueCategoryIds);
      if (uniqueCategoryIds !== undefined) {
        await assertCategoriesAssignable(tx, uniqueCategoryIds, categoryDiff);
      }
      if (uniqueTagIds !== undefined) {
        await assertTagsExist(tx, uniqueTagIds);
      }
      await markUpdatedGameRankDirty(tx, {
        beforeRow,
        patch,
        categoryIds: before.categoryIds,
        nextCategoryIds: uniqueCategoryIds ?? before.categoryIds,
      });
      if (hasScalarChanges) {
        await tx
          .update(game)
          .set(
            approvedFrom ? { ...patch, reviewStatus: 'approved', reviewedAt: new Date() } : patch,
          )
          .where(eq(game.id, id));
      }
      await replaceGameLinks(tx, id, categoryDiff, uniqueTagIds);
      const afterRow = findOneOrThrow(
        await tx.select().from(game).where(eq(game.id, id)).limit(1),
        new GameNotFoundError(id),
      );
      const after = await gameAuditSnapshot(tx, afterRow);
      if (afterRow.ledgerVersion !== beforeRow.ledgerVersion) {
        await emitLedgerGames(tx, deps.events, [id]);
      }
      await emitGameUpdated(deps.events, tx, {
        change: {
          gameId: id,
          actorId,
          before,
          after,
          ip: ip ?? null,
          userAgent: userAgent ?? null,
        },
        approvedFrom,
      });
    })
    .catch((error: unknown) => {
      if (uniqueConstraintName(error) === 'game_slug_key') {
        throw new GameSlugTakenError();
      }
      throw error;
    });
  return getAdminGame(deps, id);
}
