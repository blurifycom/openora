import { type SQL, or, inArray, and, count, asc, eq } from 'drizzle-orm';
import { GAME_BULK_CAP, GameBulkTooManyGamesError } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { game, gameProvider } from '../../schema/index.js';
import { ScopeChangedDuringLockError } from './catalog.errors.js';

const MAX_SCOPE_ATTEMPTS = 5;

export function dedupe(ids: readonly string[] | undefined): string[] {
  return ids ? [...new Set(ids.map((id) => id.toLowerCase()))] : [];
}

export function sortIds(ids: readonly string[]): string[] {
  return ids.toSorted();
}

export function targetCondition(
  gameIds: string[],
  providerIds: string[],
  providerGameFilter?: SQL,
) {
  return or(
    gameIds.length > 0 ? inArray(game.id, gameIds) : undefined,
    providerIds.length > 0
      ? and(inArray(game.providerId, providerIds), providerGameFilter)
      : undefined,
  );
}

export async function assertWithinGameBulkCap(tx: DrizzleTx, condition: SQL | undefined) {
  const [row] = await tx.select({ n: count() }).from(game).where(condition);
  const matched = Number(row?.n ?? 0);
  if (matched > GAME_BULK_CAP) {
    throw new GameBulkTooManyGamesError(matched, GAME_BULK_CAP);
  }
}

export async function resolveGameScope(
  tx: DrizzleTx,
  {
    gameIds,
    providerIds,
    gameLockMode,
    providerGameFilter,
  }: {
    gameIds: string[];
    providerIds: string[];
    gameLockMode: 'update' | 'key share';
    providerGameFilter?: SQL;
  },
) {
  const condition = targetCondition(gameIds, providerIds, providerGameFilter);
  for (const _attempt of Array.from({ length: MAX_SCOPE_ATTEMPTS })) {
    try {
      return await tx.transaction(async (tx2) => {
        const games = await tx2
          .select({
            id: game.id,
            isActive: game.isActive,
            providerId: game.providerId,
            reviewStatus: game.reviewStatus,
          })
          .from(game)
          .where(condition)
          .orderBy(asc(game.id))
          .for(gameLockMode);

        const providerRows: (typeof gameProvider.$inferSelect)[] =
          providerIds.length > 0
            ? await tx2
                .select()
                .from(gameProvider)
                .where(inArray(gameProvider.id, providerIds))
                .orderBy(asc(gameProvider.id))
                .for('update')
            : [];

        if (providerRows.length > 0) {
          const lockedIds = new Set(games.map((row) => row.id));
          const currentlyUnderLockedProviders = await tx2
            .select({ id: game.id })
            .from(game)
            .where(
              and(
                inArray(
                  game.providerId,
                  providerRows.map((row) => row.id),
                ),
                providerGameFilter,
              ),
            );
          if (currentlyUnderLockedProviders.some((row) => !lockedIds.has(row.id))) {
            throw new ScopeChangedDuringLockError();
          }
        }

        const foundGameIds = new Set(games.map((row) => row.id));
        const notFoundGameIds = sortIds(gameIds.filter((id) => !foundGameIds.has(id)));
        const foundProviderIds = new Set(providerRows.map((row) => row.id));
        const notFoundProviderIds = sortIds(providerIds.filter((id) => !foundProviderIds.has(id)));

        return { games, providerRows, notFoundGameIds, notFoundProviderIds };
      });
    } catch (error) {
      if (error instanceof ScopeChangedDuringLockError) {
        continue;
      }
      throw error;
    }
  }
  throw new ScopeChangedDuringLockError();
}

export async function approveGames(tx: DrizzleTx, gameIds: string[]) {
  if (gameIds.length === 0) {
    return [];
  }
  const rows = await tx
    .update(game)
    .set({ isActive: true, reviewStatus: 'approved', reviewedAt: new Date() })
    .where(inArray(game.id, gameIds))
    .returning({ id: game.id });
  return rows.map((row) => row.id);
}

export async function unplayableAmong(tx: DrizzleTx, condition: SQL | undefined) {
  const rows = await tx
    .select({ id: game.id })
    .from(game)
    .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
    .where(and(condition, eq(gameProvider.isActive, false)));
  return sortIds(rows.map((row) => row.id));
}
