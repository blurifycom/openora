import { eq, asc, and, inArray } from 'drizzle-orm';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { cached } from '@openora/core/server';
import { playableGameCondition } from '../../../shared/game-catalog.js';
import { featuredSlot } from '../../schema/index.js';
import { type LobbyDeps, LOBBY_CACHE_TTL_MS } from '../shared/deps.js';

const FEATURED_CACHE_KEY = 'lobby:featured:v2';

export async function getFeatured(deps: LobbyDeps) {
  return cached(deps.cache, FEATURED_CACHE_KEY, LOBBY_CACHE_TTL_MS, async () => {
    const db = deps.drizzle.db;
    const slots = await db
      .select()
      .from(featuredSlot)
      .where(eq(featuredSlot.isActive, true))
      .orderBy(asc(featuredSlot.placement), asc(featuredSlot.sortOrder));
    const gameIds = [...new Set(slots.map((slot) => slot.gameId))];
    const games =
      gameIds.length > 0
        ? await db
            .select({ game })
            .from(game)
            .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
            .where(and(inArray(game.id, gameIds), playableGameCondition()))
        : [];

    const gameMap = new Map(games.map(({ game: row }) => [row.id, row]));

    return slots.flatMap((slot) => {
      const g = gameMap.get(slot.gameId);
      return g
        ? [
            {
              id: slot.id,
              title: slot.title,
              gameId: slot.gameId,
              gameName: g.name,
              thumbnailUrl: g.thumbnailUrl,
              customThumbnailUrl: g.customThumbnailUrl,
              placement: slot.placement,
              sortOrder: slot.sortOrder,
            },
          ]
        : [];
    });
  });
}
