import type { WalletJobRun } from '../../schema/index.js';
import type { CycleTally } from '../reconciliation/cycle-tally.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { trackIncident } from './track-incident.js';

export async function reconcileDeadLetters(
  deps: ReconciliationDeps,
  {
    runId,
    threshold,
    tally,
  }: { runId: WalletJobRun['runId']; threshold: number; tally: CycleTally },
): Promise<void> {
  const deadLetters = await deps.broker?.deadLetters?.();
  if (!deadLetters) {
    return;
  }
  const overflowing = deadLetters.count > threshold;
  if (overflowing) {
    reconciliationLogger.error({ runId, deadLetters }, 'reconciliation: events are dead-lettered');
  }
  const filed = await trackIncident(
    deps,
    runId,
    'event_dead_letters',
    overflowing && {
      externalId: deadLetters.newest ?? String(deadLetters.count),
      detail: `${deadLetters.count} events dead-lettered, past the threshold of ${threshold}`,
    },
  );
  tally.add({ deliveryIncidents: filed });
}
