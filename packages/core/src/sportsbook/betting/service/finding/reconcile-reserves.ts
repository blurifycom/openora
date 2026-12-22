import { and, eq, lt, asc, sql } from 'drizzle-orm';
import { createLogger, mapConcurrent } from '@openora/core/server';
import {
  SPORTSBOOK_RECONCILE_MAX_ATTEMPTS,
  SPORTSBOOK_RECONCILE_BATCH,
} from '../../contract/index.js';
import { sportsbookBet, type SportsbookBetRow } from '../../schema/index.js';
import { applyAlignment } from '../bet/apply-alignment.js';
import { observeBet } from '../bet/observe-bet.js';
import { SportsbookBetChangedError } from '../bet/bet.errors.js';
import { fileFinding } from '../shared/file-finding.js';
import type { ReconcileDeps } from './finding.types.js';

const logger = createLogger('sportsbook');

const PROVIDER_LOOKUP_CONCURRENCY = 4;

export async function reconcileReserves(deps: ReconcileDeps, cutoff: Date): Promise<number> {
  const stale = await deps.drizzle.db
    .select()
    .from(sportsbookBet)
    .where(
      and(
        eq(sportsbookBet.status, 'reserved'),
        lt(sportsbookBet.createdAt, cutoff),
        lt(sportsbookBet.reconcileAttempts, SPORTSBOOK_RECONCILE_MAX_ATTEMPTS),
      ),
    )
    .orderBy(asc(sportsbookBet.createdAt), asc(sportsbookBet.id))
    .limit(SPORTSBOOK_RECONCILE_BATCH);

  await mapConcurrent(stale, PROVIDER_LOOKUP_CONCURRENCY, async (bet) => {
    try {
      await applyAlignment(deps.align, bet, await observeBet(deps.align, bet), null);
    } catch (err) {
      if (!(err instanceof SportsbookBetChangedError)) {
        logger.warn({ err, betId: bet.id }, 'sportsbook: reconcile of a stale reserve failed');
      }
    }
    await spendAttempt(deps, bet).catch((err: unknown) =>
      logger.error({ err, betId: bet.id }, 'sportsbook: reconcile attempt not recorded'),
    );
  });
  return stale.length;
}

async function spendAttempt(deps: ReconcileDeps, bet: SportsbookBetRow): Promise<void> {
  await deps.drizzle.db.transaction(async (tx) => {
    const [row] = await tx
      .update(sportsbookBet)
      .set({ reconcileAttempts: sql`${sportsbookBet.reconcileAttempts} + 1` })
      .where(and(eq(sportsbookBet.id, bet.id), eq(sportsbookBet.status, 'reserved')))
      .returning({ reconcileAttempts: sportsbookBet.reconcileAttempts });
    if (!row || row.reconcileAttempts < SPORTSBOOK_RECONCILE_MAX_ATTEMPTS) {
      return;
    }
    await fileFinding(tx, {
      kind: 'reserve_unresolved',
      dedupeKey: `reserve_unresolved:${bet.id}`,
      provider: bet.provider,
      betId: bet.id,
      userId: bet.userId,
      detail: { attempts: row.reconcileAttempts, createdAt: bet.createdAt.toISOString() },
    });
  });
}
