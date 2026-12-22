import {
  DRIZZLE,
  createLogger,
  retryUntilDone,
  type CoreTokenCatalog,
  type DrizzleService,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import { createCell, JOB_QUEUE } from '@openora/core/contracts';
import {
  LEDGER_GAME_RECONCILE_QUEUE,
  LEDGER_GAME_RECONCILE_INTERVAL_MS,
  LedgerGameReconcileJobSchema,
} from '../contract/index.js';
import { applyLedgerGames, reconcileLedgerGames } from '../service/shared/apply-ledger-games.js';

const logger = createLogger('gaming');

export function wireLedgerGames(ctx: PluginContext<CoreTokenCatalog>) {
  const drizzle = createCell<DrizzleService | undefined>(undefined);
  const requireDrizzle = () => {
    const bound = drizzle.get();
    if (!bound) {
      throw new Error('gaming: ledger projection not constructed yet');
    }
    return bound;
  };

  ctx.events.on('gaming.ledger_game.projected', async ({ games }) => {
    await applyLedgerGames(requireDrizzle().db, games);
  });

  ctx.jobs.worker({
    queue: LEDGER_GAME_RECONCILE_QUEUE,
    schema: LedgerGameReconcileJobSchema,
    handler: async () => {
      const projected = await reconcileLedgerGames(requireDrizzle().db);
      if (projected > 0) {
        logger.warn({ projected }, 'gaming: ledger_game reconcile projected unreported games');
      }
    },
  });

  return (c: TypedContainer<CoreTokenCatalog>, schedules: boolean) => {
    drizzle.set(c.get(DRIZZLE));
    const bootBackfill = new AbortController();
    c.onDispose(() => bootBackfill.abort());
    const db = requireDrizzle().db;
    void retryUntilDone(() => reconcileLedgerGames(db), {
      signal: bootBackfill.signal,
      onFailure: (err, retryInMs) =>
        logger.error({ err, retryInMs }, 'gaming: ledger_game boot backfill failed, retrying'),
    }).then((projected) => {
      if (projected !== undefined) {
        logger.info({ projected }, 'gaming: ledger_game backfilled at boot');
      }
    });
    if (schedules) {
      void c
        .get(JOB_QUEUE)
        .schedule(
          LEDGER_GAME_RECONCILE_QUEUE,
          'gaming-ledger-game-reconcile',
          {},
          { everyMs: LEDGER_GAME_RECONCILE_INTERVAL_MS },
        )
        .catch((err: unknown) => {
          logger.error({ err }, 'gaming: ledger_game reconcile schedule failed');
        });
    }
  };
}
