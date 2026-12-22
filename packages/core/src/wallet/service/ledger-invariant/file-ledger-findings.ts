import { sql, and, eq, inArray, notLike } from 'drizzle-orm';
import { type WalletJobRun, walletReconciliationFinding } from '../../schema/index.js';
import { countOpenFindings } from '../reconciliation-checks/file-and-alert.js';
import type { ReconciliationFindingInput } from '../reconciliation-finding/finding-values.js';
import { recordReconciliationFindingsInTransaction } from '../reconciliation-finding/record-reconciliation-finding.js';
import type { ReconciliationDeps } from '../reconciliation/deps.js';
import { type LedgerPairCheck, ledgerPairKey, LEDGER_FINDING_LABEL } from './ledger-pair-key.js';

export async function closeBaselinedUnchecked(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  pairs: readonly LedgerPairCheck[],
): Promise<void> {
  if (pairs.length === 0) {
    return;
  }
  const baselineOf = new Map(
    pairs.map((pair) => [
      ledgerPairKey(pair.walletId, pair.currency),
      pair.advancedTo ?? pair.baselineId,
    ]),
  );
  const pairKey = sql<string>`substring(${walletReconciliationFinding.externalId} from '^wallet:[^:]+:[^:]+')`;
  await deps.drizzle.db.transaction(async (txn) => {
    const closed = await txn
      .update(walletReconciliationFinding)
      .set({
        status: 'resolved',
        resolvedAt: new Date(),
        resolutionNote: `baselined; checked by ledger invariant run ${runId}`,
      })
      .where(
        and(
          eq(walletReconciliationFinding.kind, 'ledger_invariant_unchecked'),
          eq(walletReconciliationFinding.providerName, LEDGER_FINDING_LABEL),
          eq(walletReconciliationFinding.status, 'open'),
          inArray(pairKey, [...baselineOf.keys()]),
          notLike(walletReconciliationFinding.externalId, '%:backfill:%'),
        ),
      )
      .returning({ id: walletReconciliationFinding.id, pairKey });
    for (const { id, pairKey: key } of closed) {
      await deps.audit.recordInTransaction(txn, {
        actorType: 'system',
        action: 'wallet.reconciliation_finding.resolved',
        resourceType: 'wallet_reconciliation_finding',
        resourceId: id,
        before: { status: 'open' },
        after: {
          status: 'resolved',
          outcome: 'baselined',
          runId,
          baselineId: baselineOf.get(key) ?? null,
        },
      });
    }
  });
}

export async function fileLedgerFindings(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  findings: readonly ReconciliationFindingInput[],
): Promise<number> {
  return deps.drizzle.db.transaction(async (txn) => {
    const filed = await recordReconciliationFindingsInTransaction(txn, findings, deps.audit);
    const newBreaches = filed.filter((f) => f.kind === 'ledger_invariant_breach').length;
    if (newBreaches > 0) {
      await deps.events.emitInTransaction(txn, 'wallet.reconciliation.alert', {
        runId,
        openFindings: await countOpenFindings(deps, txn),
        threshold: 0,
      });
    }
    return newBreaches;
  });
}
