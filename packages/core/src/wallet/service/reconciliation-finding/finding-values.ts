import type { WalletReconciliationFindingKind } from '@openora/core/contracts';
import type { WalletReconciliationFinding as WalletReconciliationFindingRow } from '../../schema/index.js';

export type ReconciliationFindingInput = {
  runId: string;
  providerName: string;
  kind: WalletReconciliationFindingKind;
  currency?: string | null;
  network?: string | null;
  amount?: string | null;
  address?: string | null;
  tag?: string | null;
  txHash?: string | null;
  sourceAddress?: string | null;
  externalId?: string | null;
  transactionId?: string | null;
  detail?: string | null;
};

export function findingRecordedAudit(
  findingId: WalletReconciliationFindingRow['id'],
  input: ReconciliationFindingInput,
) {
  const {
    address: _address,
    tag: _tag,
    txHash: _txHash,
    sourceAddress: _sourceAddress,
    ...auditable
  } = input;
  return {
    actorType: 'system' as const,
    action: 'wallet.reconciliation_finding.recorded',
    resourceType: 'wallet_reconciliation_finding',
    resourceId: findingId,
    after: auditable,
  };
}

export function findingValues(input: ReconciliationFindingInput) {
  return {
    runId: input.runId,
    providerName: input.providerName,
    kind: input.kind,
    currency: input.currency ?? null,
    network: input.network ?? null,
    amount: input.amount ?? null,
    address: input.address ?? null,
    tag: input.tag ?? null,
    txHash: input.txHash ?? null,
    sourceAddress: input.sourceAddress ?? null,
    externalId: input.externalId ?? null,
    transactionId: input.transactionId ?? null,
    detail: input.detail ?? null,
  };
}
