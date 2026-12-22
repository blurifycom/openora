import { and, eq, isNull } from 'drizzle-orm';
import type { AuditWritePort } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { walletReconciliationFinding } from '../../schema/index.js';
import { type ReconciliationFindingInput, findingRecordedAudit } from './finding-values.js';
import { SAME_DEPOSIT_KIND, isRefundedDeposit } from './insert-finding.js';

export async function fillUnreadableFinding(
  db: DrizzleDb | DrizzleTx,
  input: ReconciliationFindingInput,
  audit: AuditWritePort,
): Promise<void> {
  const { amount, externalId } = input;
  if (!amount || !externalId || !SAME_DEPOSIT_KIND[input.kind]) {
    return;
  }
  const filled = {
    amount,
    currency: input.currency ?? null,
    network: input.network ?? null,
    address: input.address ?? null,
    tag: input.tag ?? null,
    txHash: input.txHash ?? null,
    sourceAddress: input.sourceAddress ?? null,
    detail: null,
  };
  const stillUnreadable = and(
    eq(walletReconciliationFinding.kind, 'missing_deposit'),
    eq(walletReconciliationFinding.providerName, input.providerName),
    eq(walletReconciliationFinding.externalId, externalId),
    eq(walletReconciliationFinding.status, 'open'),
    isNull(walletReconciliationFinding.amount),
  );
  await db.transaction(async (txn) => {
    if (await isRefundedDeposit(txn, input.providerName, externalId)) {
      return;
    }
    const [row] = await txn
      .select({
        id: walletReconciliationFinding.id,
        amount: walletReconciliationFinding.amount,
        currency: walletReconciliationFinding.currency,
        network: walletReconciliationFinding.network,
        address: walletReconciliationFinding.address,
        detail: walletReconciliationFinding.detail,
      })
      .from(walletReconciliationFinding)
      .where(stillUnreadable)
      .for('update');
    if (!row) {
      return;
    }
    await txn.update(walletReconciliationFinding).set(filled).where(stillUnreadable);
    const { id, address, ...before } = row;
    const recorded = findingRecordedAudit(id, input);
    const { kind: _kind, runId: _runId, ...reported } = recorded.after;
    await audit.recordInTransaction(txn, {
      ...recorded,
      action: 'wallet.reconciliation_finding.filled',
      before,
      after: { ...reported, detail: null, addressChanged: address !== filled.address },
    });
  });
}
