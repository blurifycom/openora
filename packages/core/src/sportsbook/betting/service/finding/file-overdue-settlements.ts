import { sql } from 'drizzle-orm';
import { SPORTSBOOK_RECONCILE_BATCH } from '../../contract/index.js';
import { sportsbookReconciliationFinding, sportsbookBet } from '../../schema/index.js';
import type { ReconcileDeps } from './finding.types.js';

export async function fileOverdueSettlements(deps: ReconcileDeps, cutoff: Date): Promise<number> {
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
