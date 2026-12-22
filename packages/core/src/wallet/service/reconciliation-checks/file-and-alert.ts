import { and, eq, inArray, count, ne } from 'drizzle-orm';
import type { DrizzleTx, DrizzleDb } from '@openora/core/server';
import { type WalletJobRun, walletReconciliationFinding } from '../../schema/index.js';
import type { ReconciliationFindingInput } from '../reconciliation-finding/finding-values.js';
import { recordReconciliationFindingsInTransaction } from '../reconciliation-finding/record-reconciliation-finding.js';
import type { ReconciliationDeps } from '../reconciliation/deps.js';

export async function fileAndAlert(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  runId: WalletJobRun['runId'],
  findings: readonly ReconciliationFindingInput[],
): Promise<number> {
  if (findings.length === 0) {
    return 0;
  }
  const [earlier] = await txn
    .select({ id: walletReconciliationFinding.id })
    .from(walletReconciliationFinding)
    .where(
      and(
        eq(walletReconciliationFinding.runId, runId),
        inArray(walletReconciliationFinding.kind, [...new Set(findings.map((f) => f.kind))]),
      ),
    )
    .limit(1);
  const filed = await recordReconciliationFindingsInTransaction(txn, findings, deps.audit);
  if (filed.length > 0 && !earlier) {
    await deps.events.emitInTransaction(txn, 'wallet.reconciliation.alert', {
      runId,
      openFindings: await countOpenFindings(deps, txn),
      threshold: 0,
    });
  }
  return filed.length;
}

export async function fileCheckFinding(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  findings: readonly ReconciliationFindingInput[],
): Promise<number> {
  return findings.length === 0
    ? 0
    : deps.drizzle.db.transaction((txn) => fileAndAlert(deps, txn, runId, findings));
}

export async function countOpenFindings(
  deps: ReconciliationDeps,
  db: DrizzleDb | DrizzleTx = deps.drizzle.db,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(walletReconciliationFinding)
    .where(
      and(
        eq(walletReconciliationFinding.status, 'open'),
        ne(walletReconciliationFinding.kind, 'below_minimum_deposit'),
      ),
    );
  return Number(row?.n ?? 0);
}
