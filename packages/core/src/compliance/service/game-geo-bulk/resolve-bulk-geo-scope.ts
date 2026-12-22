import { type SQL, or, inArray, count } from 'drizzle-orm';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { GAME_BULK_CAP, GameBulkTooManyGamesError } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';

function bulkGameGeoTargetCondition(gameIds: string[], providerIds: string[]): SQL | undefined {
  return or(
    gameIds.length > 0 ? inArray(game.id, gameIds) : undefined,
    providerIds.length > 0 ? inArray(game.providerId, providerIds) : undefined,
  );
}

export async function resolveBulkGeoScope(
  tx: DrizzleTx,
  gameIds: string[],
  providerIds: string[],
  limit: number,
): Promise<{
  games: { id: string; providerId: string }[];
  notFoundGameIds: string[];
  notFoundProviderIds: string[];
}> {
  const games = await tx
    .select({ id: game.id, providerId: game.providerId })
    .from(game)
    .where(bulkGameGeoTargetCondition(gameIds, providerIds))
    .limit(limit);
  const foundGameIds = new Set(games.map((row) => row.id));
  const notFoundGameIds = gameIds.filter((id) => !foundGameIds.has(id)).toSorted();

  const foundProviderIds =
    providerIds.length > 0
      ? new Set(
          (
            await tx
              .select({ id: gameProvider.id })
              .from(gameProvider)
              .where(inArray(gameProvider.id, providerIds))
          ).map((row) => row.id),
        )
      : new Set<string>();
  const notFoundProviderIds = providerIds.filter((id) => !foundProviderIds.has(id)).toSorted();

  return { games, notFoundGameIds, notFoundProviderIds };
}

export async function assertWithinGeoCap(
  tx: DrizzleTx,
  gameIds: string[],
  providerIds: string[],
  scopeLength: number,
): Promise<void> {
  if (scopeLength <= GAME_BULK_CAP) {
    return;
  }
  const [{ n }] = await tx
    .select({ n: count() })
    .from(game)
    .where(bulkGameGeoTargetCondition(gameIds, providerIds));
  throw new GameBulkTooManyGamesError(Number(n), GAME_BULK_CAP);
}
