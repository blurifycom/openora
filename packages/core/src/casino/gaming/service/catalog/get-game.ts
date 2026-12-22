import { eq, type SQL } from 'drizzle-orm';
import { findOneOrThrow } from '@openora/core/server';
import {
  toGame,
  toAdminGame,
  isGamePlayable,
  categoriesByGameIds,
  tagsByGameIds,
} from '../../../shared/game-catalog.js';
import { type Game, game, gameProvider } from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';
import { GameNotFoundError } from '../shared/shared.errors.js';

export async function getGame(
  deps: GamingDeps,
  id: Game['id'],
  opts: { activeOnly?: boolean; includeInvisibleTags?: boolean } = {},
) {
  return toGame(await findGame(deps, eq(game.id, id), id, opts));
}

export async function getGameBySlug(
  deps: GamingDeps,
  slug: Game['slug'],
  opts: { activeOnly?: boolean; includeInvisibleTags?: boolean } = {},
) {
  return toGame(await findGame(deps, eq(game.slug, slug), slug, opts));
}

export async function getAdminGame(deps: GamingDeps, id: Game['id']) {
  return toAdminGame(await findGame(deps, eq(game.id, id), id, { includeInvisibleTags: true }));
}

async function findGame(
  deps: GamingDeps,
  where: SQL,
  key: string,
  opts: { activeOnly?: boolean; includeInvisibleTags?: boolean },
) {
  const row = findOneOrThrow(
    await deps.drizzle.db
      .select({ game, provider: gameProvider })
      .from(game)
      .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
      .where(where),
    new GameNotFoundError(key),
  );
  if (opts.activeOnly && !isGamePlayable(row.game, row.provider)) {
    throw new GameNotFoundError(key);
  }
  const [categories, tags] = await Promise.all([
    categoriesByGameIds(deps.drizzle.db, [row.game.id], opts.activeOnly),
    tagsByGameIds(deps.drizzle.db, [row.game.id], {
      includeInvisible: opts.includeInvisibleTags,
    }),
  ]);
  return {
    ...row,
    categories: categories.get(row.game.id) ?? [],
    tags: tags.get(row.game.id) ?? [],
  };
}
