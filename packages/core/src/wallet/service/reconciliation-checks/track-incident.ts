import { and, eq } from 'drizzle-orm';
import type { WalletReconciliationFindingKind } from '@openora/core/contracts';
import { type WalletJobRun, walletReconciliationFinding } from '../../schema/index.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { closeFindings } from './close-findings.js';
import { fileAndAlert, countOpenFindings } from './file-and-alert.js';

const EVENT_PIPELINE_FINDING_LABEL = 'event-pipeline';

export async function trackIncident(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  kind: Extract<WalletReconciliationFindingKind, 'outbox_relay_lag' | 'event_dead_letters'>,
  incident: { externalId: string; detail: string } | false | undefined,
): Promise<number> {
  const filed = await deps.drizzle.db.transaction(async (txn) => {
    if (!incident) {
      await closeFindings(deps, txn, {
        kind,
        outcome: 'cleared',
        resolutionNote: 'the backlog cleared',
      });
      return 0;
    }
    const [open] = await txn
      .select({ id: walletReconciliationFinding.id })
      .from(walletReconciliationFinding)
      .where(
        and(
          eq(walletReconciliationFinding.kind, kind),
          eq(walletReconciliationFinding.status, 'open'),
        ),
      )
      .limit(1);
    if (open) {
      return 0;
    }
    return fileAndAlert(deps, txn, runId, [
      { runId, providerName: EVENT_PIPELINE_FINDING_LABEL, kind, ...incident },
    ]);
  });
  if (filed > 0) {
    try {
      deps.events.emit('wallet.reconciliation.alert', {
        runId,
        openFindings: await countOpenFindings(deps),
        threshold: 0,
      });
    } catch (err) {
      reconciliationLogger.error({ err, runId, kind }, 'reconciliation: the direct alert failed');
    }
  }
  return filed;
}
