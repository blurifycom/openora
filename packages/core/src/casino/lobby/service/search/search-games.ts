import { and, ilike, eq, asc } from 'drizzle-orm';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { likeContains } from '@openora/core/server';
import {
  playableGameCondition,
  categoriesByGameIds,
  tagsByGameIds,
} from '../../../shared/game-catalog.js';
import type { LobbyDeps } from '../shared/deps.js';
import { toGameSummary } from '../shared/shared.mappers.js';

export async function searchGames(deps: LobbyDeps, query: string) {
  const db = deps.drizzle.replica;
  const whereClause = and(ilike(game.name, likeContains(query)), playableGameCondition());

  const rows = await db
    .select({ game, provider: gameProvider })
    .from(game)
    .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
    .where(whereClause)
    .orderBy(asc(game.name))
    .limit(50);
  const [categories, tags] = await Promise.all([
    categoriesByGameIds(
      db,
      rows.map((r) => r.game.id),
      true,
    ),
    tagsByGameIds(
      db,
      rows.map((r) => r.game.id),
    ),
  ]);

  return rows.map((r) =>
    toGameSummary({
      ...r,
      categories: categories.get(r.game.id) ?? [],
      tags: tags.get(r.game.id) ?? [],
    }),
  );
}
