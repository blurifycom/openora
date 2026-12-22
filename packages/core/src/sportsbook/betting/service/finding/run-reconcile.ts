import { MINUTE_MS } from '@openora/core/contracts';
import { readConfig } from '../config/read-config.js';
import { fileOverdueSettlements } from './file-overdue-settlements.js';
import type { ReconcileDeps, ReconcileSummary } from './finding.types.js';
import { reconcileReserves } from './reconcile-reserves.js';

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
