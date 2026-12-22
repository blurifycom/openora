import type { WalletJobRun } from '../../schema/index.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { trackIncident } from './track-incident.js';

export async function reconcileDeadLetters(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  threshold: number,
  counts: { deliveryIncidents: number },
): Promise<void> {
  const deadLetters = await deps.broker?.deadLetters?.();
  if (!deadLetters) {
    return;
  }
  const overflowing = deadLetters.count > threshold;
  if (overflowing) {
    reconciliationLogger.error({ runId, deadLetters }, 'reconciliation: events are dead-lettered');
  }
  counts.deliveryIncidents += await trackIncident(
    deps,
    runId,
    'event_dead_letters',
    overflowing && {
      externalId: deadLetters.newest ?? String(deadLetters.count),
      detail: `${deadLetters.count} events dead-lettered, past the threshold of ${threshold}`,
    },
  );
}
