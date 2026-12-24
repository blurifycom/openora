import { and, eq, inArray } from 'drizzle-orm';
import { type DrizzleTx, moneyEquals } from '@openora/core/server';
import {
  type WalletReconciliationFindingRow,
  type WalletTransaction,
  walletReconciliationFinding,
} from '../../schema/index.js';
import {
  closeDepositFindings,
  UNCREDITED_DEPOSIT_KINDS,
} from '../reconciliation-checks/close-findings.js';
import {
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import type { WalletDeps } from '../shared/deps.js';

type SettledDeposit = Pick<WalletTransaction, 'amount' | 'currency'> & {
  providerName: WalletReconciliationFindingRow['providerName'];
  externalId: NonNullable<WalletReconciliationFindingRow['externalId']>;
  transactionId: WalletTransaction['id'];
};

export async function settleDepositFindings(
  deps: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  deposit: SettledDeposit,
): Promise<void> {
  const reported = await txn
    .select()
    .from(walletReconciliationFinding)
    .where(
      and(
        inArray(walletReconciliationFinding.kind, [...UNCREDITED_DEPOSIT_KINDS]),
        eq(walletReconciliationFinding.providerName, deposit.providerName),
        eq(walletReconciliationFinding.externalId, deposit.externalId),
        eq(walletReconciliationFinding.status, 'open'),
      ),
    );
  for (const finding of reported) {
    await keepDisagreement(deps, txn, finding, deposit);
  }
  await closeDepositFindings(deps, txn, deposit);
}

async function keepDisagreement(
  deps: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  { providerName, externalId, transactionId, amount, currency }: SettledDeposit,
): Promise<void> {
  const kind = disagreementKind(finding, { amount, currency });
  if (kind === null) {
    return;
  }
  await recordReconciliationFindingInTransaction(
    txn,
    {
      runId: OUT_OF_CYCLE_RUN_ID,
      providerName,
      kind,
      currency: finding.currency,
      network: finding.network,
      amount: finding.amount,
      address: finding.address,
      tag: finding.tag,
      txHash: finding.txHash,
      sourceAddress: finding.sourceAddress,
      externalId,
      transactionId,
      detail: `ledger settled ${amount} ${currency}, the provider first reported ${finding.amount} ${finding.currency}`,
    },
    deps.audit,
  );
}

function disagreementKind(
  finding: Pick<WalletReconciliationFindingRow, 'amount' | 'currency'>,
  { amount, currency }: Pick<SettledDeposit, 'amount' | 'currency'>,
) {
  if (finding.currency !== null && finding.currency.toUpperCase() !== currency.toUpperCase()) {
    return 'currency_mismatch' as const;
  }
  return finding.amount === null || moneyEquals(finding.amount, amount)
    ? null
    : ('amount_mismatch' as const);
}
