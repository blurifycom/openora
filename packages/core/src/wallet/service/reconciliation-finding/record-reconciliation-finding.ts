import { and, eq, isNull } from 'drizzle-orm';
import type { AuditWritePort, WalletReconciliationFindingKind } from '@openora/core/contracts';
import { foldAsync, type DrizzleDb, type DrizzleTx } from '@openora/core/server';
import { walletReconciliationFinding } from '../../schema/index.js';
import { fillUnreadableFinding } from './fill-unreadable-finding.js';
import {
  type ReconciliationFindingInput,
  findingRecordedAudit,
  findingValues,
} from './finding-values.js';
import { insertFinding } from './insert-finding.js';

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
  }
  return row !== undefined;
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
  const none: ReconciliationFindingInput[] = [];
  return foldAsync(filed, {
    seed: none,
    step: async (recorded, row) => {
      const input = byKey.get(keyOf(row));
      if (!input) {
        return recorded;
      }
      await audit.recordInTransaction(txn, findingRecordedAudit(row.id, input));
      return [...recorded, input];
    },
  });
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
