import { and, eq, isNull } from 'drizzle-orm';
import type { AuditWritePort, WalletReconciliationFindingKind } from '@openora/core/contracts';
import { mapConcurrent, type DrizzleDb, type DrizzleTx } from '@openora/core/server';
import { walletReconciliationFinding } from '../../schema/index.js';
import { fillUnreadableFinding } from './fill-unreadable-finding.js';
import {
  type ReconciliationFindingInput,
  findingRecordedAudit,
  findingValues,
} from './finding-values.js';
import { SAME_DEPOSIT_KIND, insertFinding } from './insert-finding.js';
import { linkFindingToLedger } from './link-finding-to-ledger.js';

export const OUT_OF_CYCLE_RUN_ID = '00000000-0000-0000-0000-000000000000';

export async function recordReconciliationFinding(
  db: DrizzleDb | DrizzleTx,
  input: ReconciliationFindingInput,
  audit?: AuditWritePort,
): Promise<boolean> {
  if (REFILED_WHEN_STUCK_AGAIN.has(input.kind)) {
    return fileOrReopenFinding(db, input, audit);
  }
  const row = await insertFinding(db, input);
  if (row && audit) {
    await audit.record(findingRecordedAudit(row.id, input));
  } else if (!row && audit) {
    await fillUnreadableFinding(db, input, audit);
    await db.transaction((txn) => linkOpenDepositFinding(txn, input, audit));
  }
  return row !== undefined;
}

export async function recordReconciliationFindingInTransaction(
  txn: DrizzleTx,
  input: ReconciliationFindingInput,
  audit: AuditWritePort,
): Promise<boolean> {
  const row = await insertFinding(txn, input);
  if (row) {
    await audit.recordInTransaction(txn, findingRecordedAudit(row.id, input));
  } else {
    await linkOpenDepositFinding(txn, input, audit);
  }
  return row !== undefined;
}

async function linkOpenDepositFinding(
  txn: DrizzleTx,
  { kind, providerName, externalId, transactionId }: ReconciliationFindingInput,
  audit: AuditWritePort,
): Promise<void> {
  if (SAME_DEPOSIT_KIND[kind] && externalId && transactionId) {
    await linkFindingToLedger(txn, { providerName, externalId, transactionId }, audit);
  }
}

export async function recordReconciliationFindingsInTransaction(
  txn: DrizzleTx,
  inputs: readonly ReconciliationFindingInput[],
  audit: AuditWritePort,
): Promise<ReconciliationFindingInput[]> {
  if (inputs.length === 0) {
    return [];
  }
  const keyOf = (f: Pick<ReconciliationFindingInput, 'kind' | 'providerName' | 'externalId'>) =>
    `${f.kind}:${f.providerName}:${f.externalId}`;
  const byKey = new Map(inputs.map((input) => [keyOf(input), input]));
  const filed = await txn
    .insert(walletReconciliationFinding)
    .values(inputs.map(findingValues))
    .onConflictDoNothing()
    .returning({
      id: walletReconciliationFinding.id,
      kind: walletReconciliationFinding.kind,
      providerName: walletReconciliationFinding.providerName,
      externalId: walletReconciliationFinding.externalId,
    });
  const recorded = filed.flatMap((row) => {
    const input = byKey.get(keyOf(row));
    return input ? [{ id: row.id, input }] : [];
  });
  await mapConcurrent(recorded, 1, ({ id, input }) =>
    audit.recordInTransaction(txn, findingRecordedAudit(id, input)),
  );
  return recorded.map(({ input }) => input);
}

const REFILED_WHEN_STUCK_AGAIN: ReadonlySet<WalletReconciliationFindingKind> = new Set([
  'stuck_withdrawal_requested',
  'stuck_withdrawal_approved',
  'stuck_withdrawal_processing',
]);

async function fileOrReopenFinding(
  db: DrizzleDb | DrizzleTx,
  input: ReconciliationFindingInput,
  audit?: AuditWritePort,
): Promise<boolean> {
  return db.transaction(async (txn) => {
    const [closedByCycle] = input.externalId
      ? await txn
          .select({
            id: walletReconciliationFinding.id,
            status: walletReconciliationFinding.status,
            resolvedAt: walletReconciliationFinding.resolvedAt,
            resolutionNote: walletReconciliationFinding.resolutionNote,
            runId: walletReconciliationFinding.runId,
            detail: walletReconciliationFinding.detail,
            amount: walletReconciliationFinding.amount,
          })
          .from(walletReconciliationFinding)
          .where(
            and(
              eq(walletReconciliationFinding.kind, input.kind),
              eq(walletReconciliationFinding.providerName, input.providerName),
              eq(walletReconciliationFinding.externalId, input.externalId),
              eq(walletReconciliationFinding.status, 'resolved'),
              isNull(walletReconciliationFinding.resolvedBy),
            ),
          )
          .for('update')
      : [];
    if (!closedByCycle) {
      const [filed] = await txn
        .insert(walletReconciliationFinding)
        .values(findingValues(input))
        .onConflictDoNothing()
        .returning({ id: walletReconciliationFinding.id });
      if (filed && audit) {
        await audit.recordInTransaction(txn, findingRecordedAudit(filed.id, input));
      }
      return filed !== undefined;
    }
    await txn
      .update(walletReconciliationFinding)
      .set({
        status: 'open',
        resolvedAt: null,
        resolutionNote: null,
        runId: input.runId,
        amount: input.amount ?? null,
        detail: input.detail ?? null,
      })
      .where(eq(walletReconciliationFinding.id, closedByCycle.id));
    if (audit) {
      const { id, resolvedAt, ...closed } = closedByCycle;
      const recorded = findingRecordedAudit(id, input);
      await audit.recordInTransaction(txn, {
        ...recorded,
        action: 'wallet.reconciliation_finding.reopened',
        before: { ...closed, resolvedAt: resolvedAt?.toISOString() ?? null },
        after: { ...recorded.after, status: 'open' },
      });
    }
    return true;
  });
}
