import { MINUTE_MS } from '@openora/core/contracts';
import { oldestUnrelayedEvent } from '@openora/core/server';
import type { WalletJobRun } from '../../schema/index.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { trackIncident } from './track-incident.js';

export async function reconcileOutboxLag(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  lagAlertMinutes: number,
  counts: { deliveryIncidents: number },
): Promise<void> {
  const oldest = await oldestUnrelayedEvent(deps.drizzle.db);
  const lagged =
    oldest && Date.now() - oldest.occurredAt.getTime() > lagAlertMinutes * MINUTE_MS
      ? oldest
      : undefined;
  if (lagged) {
    reconciliationLogger.error(
      { runId, oldest: lagged },
      'reconciliation: the event outbox is not relaying',
    );
  }
  counts.deliveryIncidents += await trackIncident(
    deps,
    runId,
    'outbox_relay_lag',
    lagged && {
      externalId: `${lagged.eventId}:${runId}`,
      detail: `event ${lagged.eventId} waits to be relayed since ${lagged.occurredAt.toISOString()}`,
    },
  );
}
