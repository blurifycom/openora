import { eq, inArray } from 'drizzle-orm';
import type { PgTable, PgColumn } from 'drizzle-orm/pg-core';
import type {
  GamingSetGameAvailabilityArgs,
  GamingSetGameAvailabilityOutcome,
  GamingNotifyGamesChangedArgs,
} from '@openora/core/contracts';
import { mapConcurrent, chunk, type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { markCategoriesRankDirtyForGames } from '../../../shared/game-catalog.js';
import { GAMES_CHANGED_EVENT_BATCH } from '../../contract/index.js';
import { game, gameTag, gameProvider, type Game } from '../../schema/index.js';
import { emitLedgerGames } from '../shared/apply-ledger-games.js';
import type { GamingDeps } from '../shared/deps.js';
import { GameNotFoundError } from '../shared/shared.errors.js';

export async function setGameAvailability(deps: GamingDeps, args: GamingSetGameAvailabilityArgs) {
  return deps.drizzle.db.transaction(async (tx) => {
    const outcome = await setGameAvailabilityInTransaction(tx, args);
    if (outcome.changed) {
      await deps.events.emitInTransaction(tx, 'gaming.game.availability_changed', outcome.event);
    }
    return { changed: outcome.changed };
  });
}

export async function setGameAvailabilityInTransaction(
  tx: unknown,
  { gameId, isUnavailable }: GamingSetGameAvailabilityArgs,
): Promise<GamingSetGameAvailabilityOutcome> {
  const txn = tx as DrizzleTx;
  const current = findOneOrThrow(
    await txn
      .select({ isUnavailable: game.isUnavailable })
      .from(game)
      .where(eq(game.id, gameId))
      .limit(1)
      .for('no key update'),
    new GameNotFoundError(gameId),
  );
  if (current.isUnavailable === isUnavailable) {
    return { changed: false };
  }
  await txn.update(game).set({ isUnavailable }).where(eq(game.id, gameId));
  await markCategoriesRankDirtyForGames(txn, [gameId]);
  return {
    changed: true,
    event: { gameId, before: { isUnavailable: !isUnavailable }, after: { isUnavailable } },
  };
}

export async function notifyGamesChanged(
  deps: GamingDeps,
  { gameIds, tagIds = [], providerIds = [] }: GamingNotifyGamesChangedArgs,
): Promise<void> {
  const changedGameIds = await findExistingIds(deps, game, game.id, gameIds);
  if (changedGameIds.length === 0) {
    return;
  }
  const [previousTagIds, previousProviderIds] = await Promise.all([
    findExistingIds(deps, gameTag, gameTag.id, tagIds),
    findExistingIds(deps, gameProvider, gameProvider.id, providerIds),
  ]);
  await deps.drizzle.db.transaction(async (tx) => {
    await markCategoriesRankDirtyForGames(tx, changedGameIds);
    await emitLedgerGames(tx, deps.events, changedGameIds);
    const longest = Math.max(
      changedGameIds.length,
      previousTagIds.length,
      previousProviderIds.length,
    );
    const starts = Array.from(
      { length: Math.ceil(longest / GAMES_CHANGED_EVENT_BATCH) },
      (_, index) => index * GAMES_CHANGED_EVENT_BATCH,
    );
    for (const start of starts) {
      const end = start + GAMES_CHANGED_EVENT_BATCH;
      await deps.events.emitInTransaction(tx, 'gaming.games.changed', {
        gameIds: changedGameIds.slice(start, end),
        tagIds: previousTagIds.slice(start, end),
        providerIds: previousProviderIds.slice(start, end),
      });
    }
  });
}

export async function projectLedgerGames(
  deps: GamingDeps,
  gameIds: readonly Game['id'][],
): Promise<void> {
  await deps.drizzle.db.transaction((tx) => emitLedgerGames(tx, deps.events, gameIds));
}

async function findExistingIds(
  deps: GamingDeps,
  table: PgTable,
  column: PgColumn,
  ids: readonly string[],
) {
  const uniqueIds = [...new Set(ids)];
  const found = await mapConcurrent(
    chunk(uniqueIds, GAMES_CHANGED_EVENT_BATCH),
    1,
    async (batch) => {
      const rows = await deps.drizzle.db
        .select({ id: column })
        .from(table)
        .where(inArray(column, batch));
      return rows.map((row) => String(row.id));
    },
  );
  return found.flat();
}
