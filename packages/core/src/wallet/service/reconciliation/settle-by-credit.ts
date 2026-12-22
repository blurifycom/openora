import { eq } from 'drizzle-orm';
import { type DrizzleTx, moneyEquals } from '@openora/core/server';
import {
  type WalletReconciliationFinding as WalletReconciliationFindingRow,
  type WalletTransaction,
  walletReconciliationFinding,
  walletTransaction,
} from '../../schema/index.js';
import { DEPOSIT_FINDING_KINDS } from '../reconciliation-finding/insert-finding.js';
import { HELD_ROW_SETTLED_BY_CREDIT } from './assert-outcome-allowed.js';
import { creditDepositFinding } from './credit-deposit-finding.js';
import type { ReconciliationDeps } from './deps.js';
import {
  ReconciliationOutcomeNotAllowedError,
  ReconciliationCreditTransactionNotFoundError,
  ReconciliationCreditMismatchError,
} from './reconciliation.errors.js';
import type { OpenFinding, ResolutionOf, Settlement } from './settlement.js';

export async function settleByCredit(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  { finding, adminId }: OpenFinding,
  resolution: ResolutionOf<'credited'>,
): Promise<Settlement> {
  return DEPOSIT_FINDING_KINDS.has(finding.kind)
    ? settleByDepositCredit(deps, txn, { finding, adminId }, resolution)
    : settleByManualCredit(txn, finding, resolution);
}

async function settleByDepositCredit(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  { finding, adminId }: OpenFinding,
  resolution: ResolutionOf<'credited'>,
): Promise<Settlement> {
  if (resolution.transactionId) {
    throw new ReconciliationOutcomeNotAllowedError(
      finding.kind,
      'credited',
      'deposit_credit_names_a_transaction',
    );
  }
  const creditedDeposit = await creditDepositFinding(deps, txn, {
    finding,
    adminId,
    attributedUserId: resolution.userId,
  });
  return { transactionId: creditedDeposit.transactionId, resolutionNote: null, creditedDeposit };
}

async function settleByManualCredit(
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  resolution: ResolutionOf<'credited'>,
): Promise<Settlement> {
  if (!resolution.transactionId) {
    throw new ReconciliationOutcomeNotAllowedError(
      finding.kind,
      'credited',
      'credit_names_no_transaction',
    );
  }
  const tx = await claimableCredit(txn, finding, resolution.transactionId);
  const settledHeldRow = await linkCreditToHeldRow(txn, finding, tx);
  return { transactionId: tx.id, resolutionNote: null, settledHeldRow };
}

async function claimableCredit(
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  transactionId: WalletTransaction['id'],
): Promise<WalletTransaction> {
  const [tx] = await txn
    .select()
    .from(walletTransaction)
    .where(eq(walletTransaction.id, transactionId))
    .for('update');
  if (!tx) {
    throw new ReconciliationCreditTransactionNotFoundError(transactionId);
  }
  if (
    tx.type !== 'manual_credit' ||
    finding.currency === null ||
    tx.currency.toUpperCase() !== finding.currency.toUpperCase() ||
    finding.amount === null ||
    !moneyEquals(tx.amount, finding.amount)
  ) {
    throw new ReconciliationCreditMismatchError();
  }
  if (tx.status !== 'completed') {
    throw new ReconciliationOutcomeNotAllowedError(
      finding.kind,
      'credited',
      'credit_not_completed',
    );
  }
  const [claimed] = await txn
    .select({ id: walletReconciliationFinding.id })
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.transactionId, tx.id))
    .limit(1);
  if (claimed) {
    throw new ReconciliationOutcomeNotAllowedError(finding.kind, 'credited', 'credit_already_used');
  }
  return tx;
}

async function linkCreditToHeldRow(
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  tx: WalletTransaction,
): Promise<Settlement['settledHeldRow']> {
  const held = HELD_ROW_SETTLED_BY_CREDIT[finding.kind];
  if (!held) {
    return undefined;
  }
  const [heldRow] = finding.transactionId
    ? await txn
        .select()
        .from(walletTransaction)
        .where(eq(walletTransaction.id, finding.transactionId))
        .for('update')
    : [];
  if (heldRow?.type !== held.type || heldRow.status !== 'processing') {
    throw new ReconciliationOutcomeNotAllowedError(finding.kind, 'credited', held.refusal);
  }
  if (tx.walletId !== heldRow.walletId) {
    throw new ReconciliationCreditMismatchError();
  }
  await txn
    .update(walletTransaction)
    .set({ reversedTransactionId: heldRow.id })
    .where(eq(walletTransaction.id, tx.id));
  return { id: heldRow.id, type: held.type };
}
