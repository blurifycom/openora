import { and, eq, exists, asc, count, or, ilike, inArray } from 'drizzle-orm';
import { pageToOffset, likeContains, findOneOrThrow } from '@openora/core/server';
import {
  playableGameCondition,
  providerSummaryColumns,
  mappingsByProviderIds,
  pendingReviewCountsByProviderIds,
} from '../../../shared/game-catalog.js';
import {
  type GameCategory,
  gameProvider,
  game,
  gameCategoryGame,
  gameCategory,
} from '../../schema/index.js';
import type { GameProviderDeps } from '../shared/deps.js';
import { toProviderDetail, toProviderSummary } from '../shared/shared.mappers.js';
import { GameProviderNotFoundError } from './provider.errors.js';

export async function listActiveGameProviders(
  deps: GameProviderDeps,
  {
    page,
    limit,
    categoryId,
  }: {
    page: number;
    limit: number;
    categoryId?: GameCategory['id'];
  },
) {
  const where = and(
    eq(gameProvider.isActive, true),
    categoryId === undefined
      ? undefined
      : exists(
          deps.drizzle.db
            .select({ gameId: game.id })
            .from(game)
            .innerJoin(gameCategoryGame, eq(gameCategoryGame.gameId, game.id))
            .innerJoin(gameCategory, eq(gameCategoryGame.categoryId, gameCategory.id))
            .where(
              and(
                eq(game.providerId, gameProvider.id),
                eq(gameCategoryGame.categoryId, categoryId),
                eq(gameCategory.isActive, true),
                playableGameCondition(),
              ),
            ),
        ),
  );
  const [items, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select(providerSummaryColumns)
      .from(gameProvider)
      .where(where)
      .orderBy(asc(gameProvider.name), asc(gameProvider.slug))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(gameProvider).where(where),
  ]);
  return { items, total: Number(n), page, limit };
}

export async function listGameProvidersAdmin(
  deps: GameProviderDeps,
  {
    page,
    limit,
    q,
    isActive,
    ids,
  }: {
    page: number;
    limit: number;
    q?: string;
    isActive?: boolean;
    ids?: string[];
  },
) {
  const where = and(
    q
      ? or(ilike(gameProvider.name, likeContains(q)), ilike(gameProvider.slug, likeContains(q)))
      : undefined,
    isActive === undefined ? undefined : eq(gameProvider.isActive, isActive),
    ids ? inArray(gameProvider.id, ids) : undefined,
  );
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(gameProvider)
      .where(where)
      .orderBy(asc(gameProvider.name))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(gameProvider).where(where),
  ]);
  const providerIds = rows.map((row) => row.id);
  const [mappings, pendingCounts] = await Promise.all([
    mappingsByProviderIds(deps.drizzle.db, providerIds),
    pendingReviewCountsByProviderIds(deps.drizzle.db, providerIds),
  ]);
  return {
    items: rows.map((row) =>
      toProviderDetail(row, mappings.get(row.id) ?? [], pendingCounts.get(row.id) ?? 0),
    ),
    total: Number(n),
    page,
    limit,
  };
}

export async function getGameProvider(deps: GameProviderDeps, id: string) {
  const record = findOneOrThrow(
    await deps.drizzle.db.select().from(gameProvider).where(eq(gameProvider.id, id)).limit(1),
    new GameProviderNotFoundError(id),
  );
  const [mappings, pendingCounts] = await Promise.all([
    mappingsByProviderIds(deps.drizzle.db, [record.id]),
    pendingReviewCountsByProviderIds(deps.drizzle.db, [record.id]),
  ]);
  return toProviderDetail(record, mappings.get(record.id) ?? [], pendingCounts.get(record.id) ?? 0);
}

export async function getActiveGameProviderBySlug(deps: GameProviderDeps, slug: string) {
  const record = findOneOrThrow(
    await deps.drizzle.db
      .select()
      .from(gameProvider)
      .where(and(eq(gameProvider.slug, slug), eq(gameProvider.isActive, true)))
      .limit(1),
    new GameProviderNotFoundError(slug),
  );
  return toProviderSummary(record);
}
