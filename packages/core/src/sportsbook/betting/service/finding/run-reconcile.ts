import { MINUTE_MS } from '@openora/core/contracts';
import { readConfig } from '../config/read-config.js';
import type { ReconcileDeps, ReconcileSummary } from './finding.types.js';
import { sql, and, eq, lt, asc } from 'drizzle-orm';
import {
  SPORTSBOOK_RECONCILE_BATCH,
  SPORTSBOOK_RECONCILE_MAX_ATTEMPTS,
} from '../../contract/index.js';
import {
  sportsbookReconciliationFinding,
  sportsbookBet,
  type SportsbookBetRow,
} from '../../schema/index.js';
import { createLogger, mapConcurrent } from '@openora/core/server';
import { applyAlignment } from '../bet/apply-alignment.js';
import { observeBet } from '../bet/observe-bet.js';
import { SportsbookBetChangedError } from '../bet/bet.errors.js';
import { fileFinding } from '../shared/file-finding.js';

const logger = createLogger('sportsbook');

const PROVIDER_LOOKUP_CONCURRENCY = 4;

async function reconcileReserves(deps: ReconcileDeps, cutoff: Date): Promise<number> {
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

async function fileOverdueSettlements(deps: ReconcileDeps, cutoff: Date): Promise<number> {
  const result = await deps.drizzle.db.execute<{ id: string }>(sql`
      INSERT INTO ${sportsbookReconciliationFinding} (kind, dedupe_key, provider, bet_id, user_id, detail)
      SELECT 'settlement_overdue', 'settlement_overdue:' || b.id || ':v' || b.version, b.provider, b.id, b.user_id,
        jsonb_build_object('version', b.version, 'lastLegStartsAt', b.last_leg_starts_at)
      FROM ${sportsbookBet} b
      WHERE b.status = 'accepted' AND b.last_leg_starts_at < ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM ${sportsbookReconciliationFinding} f
          WHERE f.bet_id = b.id AND f.kind = 'settlement_overdue'
            AND f.dedupe_key = 'settlement_overdue:' || b.id || ':v' || b.version
        )
      ORDER BY b.last_leg_starts_at, b.id
      LIMIT ${SPORTSBOOK_RECONCILE_BATCH}
      ON CONFLICT (dedupe_key) WHERE status = 'open' DO NOTHING
      RETURNING id
    `);
  return result.rows.length;
}

export async function runReconcile(
  deps: ReconcileDeps,
  now = new Date(),
): Promise<ReconcileSummary> {
  const config = await readConfig(deps.config);
  const reserveCutoff = new Date(now.getTime() - config.reserveTimeoutSeconds * 1000);
  const settlementCutoff = new Date(now.getTime() - config.settlementGraceMinutes * MINUTE_MS);
  const reservesChecked = await reconcileReserves(deps, reserveCutoff);
  const overdueFiled = await fileOverdueSettlements(deps, settlementCutoff);
  return { reservesChecked, overdueFiled };
}
