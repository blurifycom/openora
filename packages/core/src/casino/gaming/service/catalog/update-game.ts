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
  if (patchInput.customThumbnailUrl !== undefined && patchInput.customThumbnailUrl !== null) {
    const host = new URL(patchInput.customThumbnailUrl).hostname;
    if (!isAllowedHost(host, deps.allowedThumbnailHosts)) {
      throw new GameThumbnailHostNotAllowedError(host);
    }
  }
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
      if (patchInput.providerId !== undefined || patchInput.aggregator !== undefined) {
        const nextProviderId = patchInput.providerId ?? beforeRow.providerId;
        const nextAggregator = patchInput.aggregator ?? beforeRow.aggregator;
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
        const lookupIds = [...new Set([...uniqueCategoryIds, ...categoryDiff.toRemove])].sort();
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
        const missing = uniqueCategoryIds.find((categoryId) => !modeById.has(categoryId));
        if (missing) {
          throw new GameCategoryNotFoundError(missing);
        }
        const ruleManaged = [...categoryDiff.toAdd, ...categoryDiff.toRemove].find(
          (categoryId) => modeById.get(categoryId) === 'rule',
        );
        if (ruleManaged) {
          throw new GameCategoryRuleManagedError(ruleManaged);
        }
      }
      if (uniqueTagIds !== undefined) {
        const rows =
          uniqueTagIds.length > 0
            ? await tx
                .select({ id: gameTag.id })
                .from(gameTag)
                .where(inArray(gameTag.id, uniqueTagIds))
                .for('key share')
            : [];
        const found = new Set(rows.map((r) => r.id));
        const missing = uniqueTagIds.find((tagId) => !found.has(tagId));
        if (missing) {
          throw new GameTagNotFoundError(missing);
        }
      }
      const anticipatedAfterCategoryIds = uniqueCategoryIds ?? before.categoryIds;
      await markCategoriesRankDirty(
        tx,
        categoryRankTriggerIds(
          {
            name: beforeRow.name,
            isActive: beforeRow.isActive,
            providerId: beforeRow.providerId,
            categoryIds: before.categoryIds,
          },
          {
            name: patch.name ?? beforeRow.name,
            providerId: patch.providerId ?? beforeRow.providerId,
            isActive: patch.isActive ?? beforeRow.isActive,
            categoryIds: anticipatedAfterCategoryIds,
          },
        ),
      );
      if (hasScalarChanges) {
        await tx
          .update(game)
          .set(
            approvedFrom ? { ...patch, reviewStatus: 'approved', reviewedAt: new Date() } : patch,
          )
          .where(eq(game.id, id));
      }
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
      if (uniqueTagIds !== undefined) {
        await tx.delete(gameTagGame).where(eq(gameTagGame.gameId, id));
        if (uniqueTagIds.length > 0) {
          await tx.insert(gameTagGame).values(uniqueTagIds.map((tagId) => ({ gameId: id, tagId })));
        }
      }
      const afterRow = findOneOrThrow(
        await tx.select().from(game).where(eq(game.id, id)).limit(1),
        new GameNotFoundError(id),
      );
      const after = await gameAuditSnapshot(tx, afterRow);
      if (afterRow.ledgerVersion !== beforeRow.ledgerVersion) {
        await emitLedgerGames(tx, deps.events, [id]);
      }
      await deps.events.emitInTransaction(tx, 'gaming.game.updated', {
        gameId: id,
        actorId,
        before,
        after,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      if (approvedFrom) {
        await deps.events.emitInTransaction(tx, 'gaming.games.reviewed', {
          actorId,
          decision: 'approve',
          previousStatus: approvedFrom,
          gameIds: [id],
          ip: ip ?? null,
          userAgent: userAgent ?? null,
        });
      }
    })
    .catch((error: unknown) => {
      if (uniqueConstraintName(error) === 'game_slug_key') {
        throw new GameSlugTakenError();
      }
      throw error;
    });
  return getAdminGame(deps, id);
}
