import { type DrizzleTx } from '@openora/core/server';
import { inArray, sql } from 'drizzle-orm';
import type { GameAddedTagLinks, GameAddedCategoryLinks } from '@openora/core/contracts';
import { type CatalogActor, markCategoriesRankDirty } from '../../../shared/game-catalog.js';
import type { AddGameTagsInput, AddGameCategoriesInput } from '../../contract/index.js';
import { gameTag, gameCategory } from '../../schema/index.js';
import {
  GameCategoryRuleManagedError,
  GameCategoryNotFoundError,
  GameTagNotFoundError,
} from '../shared/shared.errors.js';
import type { GameBulkDeps } from '../shared/deps.js';
import {
  sortIds,
  dedupe,
  targetCondition,
  assertWithinGameBulkCap,
  resolveGameScope,
} from './resolve-game-scope.js';

async function linkTagGames(tx: DrizzleTx, gameIds: string[], tagIds: string[]) {
  const { rows } = await tx.execute<{ game_id: string; tag_id: string }>(sql`
      INSERT INTO game_tag_game (game_id, tag_id)
      SELECT g, t
      FROM unnest(${sql.param(gameIds)}::uuid[]) AS g
      CROSS JOIN unnest(${sql.param(tagIds)}::uuid[]) AS t
      ON CONFLICT (game_id, tag_id) DO NOTHING
      RETURNING game_id, tag_id
    `);
  return groupAddedLinks(rows, 'tag_id', 'tagIds');
}

export async function addGameTags(
  deps: GameBulkDeps,
  { tagIds: rawTagIds, actorId, ip, userAgent, ...target }: AddGameTagsInput & CatalogActor,
) {
  const tagIds = sortIds(dedupe(rawTagIds));
  const gameIds = sortIds(dedupe(target.gameIds));
  const providerIds = sortIds(dedupe(target.providerIds));
  const condition = targetCondition(gameIds, providerIds);

  const outcome = await deps.drizzle.db.transaction(async (tx) => {
    await assertWithinGameBulkCap(tx, condition);

    const { games, notFoundGameIds, notFoundProviderIds } = await resolveGameScope(tx, {
      gameIds,
      providerIds,
      gameLockMode: 'key share',
    });

    const foundTags = await tx
      .select({ id: gameTag.id })
      .from(gameTag)
      .where(inArray(gameTag.id, tagIds))
      .for('key share');
    const foundTagIds = new Set(foundTags.map((row) => row.id));
    const missingTagId = tagIds.find((id) => !foundTagIds.has(id));
    if (missingTagId) {
      throw new GameTagNotFoundError(missingTagId);
    }

    const matchedGameIds = games.map((row) => row.id);
    const addedLinks: GameAddedTagLinks =
      matchedGameIds.length > 0 ? await linkTagGames(tx, matchedGameIds, tagIds) : [];

    const changedGameIds = addedLinks.map((link) => link.gameId);
    if (addedLinks.length > 0) {
      await deps.events.emitInTransaction(tx, 'gaming.games.bulk_updated', {
        operation: 'add_tags',
        actorId,
        target: { gameIds, providerIds },
        tagIds,
        addedLinks,
        notFound: { gameIds: notFoundGameIds, providerIds: notFoundProviderIds },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }
    return {
      notFoundGameIds,
      notFoundProviderIds,
      gamesUpdatedCount: changedGameIds.length,
      gamesUnchangedCount: matchedGameIds.length - changedGameIds.length,
    };
  });

  return {
    games: {
      updatedCount: outcome.gamesUpdatedCount,
      unchangedCount: outcome.gamesUnchangedCount,
    },
    notFound: { gameIds: outcome.notFoundGameIds, providerIds: outcome.notFoundProviderIds },
  };
}

async function linkCategoryGames(tx: DrizzleTx, gameIds: string[], categoryIds: string[]) {
  await markCategoriesRankDirty(tx, categoryIds);
  const { rows } = await tx.execute<{ game_id: string; category_id: string }>(sql`
      INSERT INTO game_category_game (game_id, category_id)
      SELECT g, c
      FROM unnest(${sql.param(gameIds)}::uuid[]) AS g
      CROSS JOIN unnest(${sql.param(categoryIds)}::uuid[]) AS c
      ON CONFLICT (game_id, category_id) DO NOTHING
      RETURNING game_id, category_id
    `);
  return groupAddedLinks(rows, 'category_id', 'categoryIds');
}

export async function addGameCategories(
  deps: GameBulkDeps,
  {
    categoryIds: rawCategoryIds,
    actorId,
    ip,
    userAgent,
    ...target
  }: AddGameCategoriesInput & CatalogActor,
) {
  const categoryIds = sortIds(dedupe(rawCategoryIds));
  const gameIds = sortIds(dedupe(target.gameIds));
  const providerIds = sortIds(dedupe(target.providerIds));
  const condition = targetCondition(gameIds, providerIds);

  const outcome = await deps.drizzle.db.transaction(async (tx) => {
    await assertWithinGameBulkCap(tx, condition);

    const { games, notFoundGameIds, notFoundProviderIds } = await resolveGameScope(tx, {
      gameIds,
      providerIds,
      gameLockMode: 'key share',
    });

    const foundCategories = await tx
      .select({ id: gameCategory.id, membershipMode: gameCategory.membershipMode })
      .from(gameCategory)
      .where(inArray(gameCategory.id, categoryIds))
      .for('key share');
    const foundCategoryIds = new Set(foundCategories.map((row) => row.id));
    const missingCategoryId = categoryIds.find((id) => !foundCategoryIds.has(id));
    if (missingCategoryId) {
      throw new GameCategoryNotFoundError(missingCategoryId);
    }
    const ruleManaged = foundCategories.find((row) => row.membershipMode === 'rule');
    if (ruleManaged) {
      throw new GameCategoryRuleManagedError(ruleManaged.id);
    }

    const matchedGameIds = games.map((row) => row.id);
    const addedLinks: GameAddedCategoryLinks =
      matchedGameIds.length > 0 ? await linkCategoryGames(tx, matchedGameIds, categoryIds) : [];

    const changedGameIds = addedLinks.map((link) => link.gameId);
    if (addedLinks.length > 0) {
      await deps.events.emitInTransaction(tx, 'gaming.games.bulk_updated', {
        operation: 'add_categories',
        actorId,
        target: { gameIds, providerIds },
        categoryIds,
        addedLinks,
        notFound: { gameIds: notFoundGameIds, providerIds: notFoundProviderIds },
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
    }
    return {
      notFoundGameIds,
      notFoundProviderIds,
      gamesUpdatedCount: changedGameIds.length,
      gamesUnchangedCount: matchedGameIds.length - changedGameIds.length,
    };
  });

  return {
    games: {
      updatedCount: outcome.gamesUpdatedCount,
      unchangedCount: outcome.gamesUnchangedCount,
    },
    notFound: { gameIds: outcome.notFoundGameIds, providerIds: outcome.notFoundProviderIds },
  };
}

export function groupAddedLinks<K extends string>(
  rows: Array<{ game_id: string } & Record<string, string>>,
  linkColumn: string,
  linkKey: K,
): Array<{ gameId: string } & Record<K, string[]>> {
  const byGame = rows.reduce(
    (grouped, row) =>
      grouped.set(row.game_id, [...(grouped.get(row.game_id) ?? []), row[linkColumn] as string]),
    new Map<string, string[]>(),
  );
  return [...byGame.entries()]
    .map(
      ([gameId, linkIds]) =>
        ({ gameId, [linkKey]: sortIds(linkIds) }) as { gameId: string } & Record<K, string[]>,
    )
    .toSorted((a, b) => (a.gameId < b.gameId ? -1 : a.gameId > b.gameId ? 1 : 0));
}
