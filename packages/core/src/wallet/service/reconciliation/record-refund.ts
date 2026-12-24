import { and, eq, or, sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  type WalletReconciliationFindingRow,
  walletTransaction,
  walletRefundedDeposit,
  type WalletTransaction,
} from '../../schema/index.js';
import { depositAddressOwner } from '../deposit-address/deposit-address-owner.js';
import { recordRefundedDeposit } from '../deposit/credit-deposit-by-hand.js';
import {
  DepositAlreadyOnLedgerError,
  HeldDepositNotFoundError,
} from '../deposit/deposit.errors.js';
import { isUncredited } from '../deposit/is-uncredited.js';
import type { ReconciliationDeps } from './deps.js';
import {
  ReconciliationOutcomeNotAllowedError,
  DepositAlreadyRefundedError,
} from './reconciliation.errors.js';

export async function recordRefund(
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
): Promise<void> {
  if (!finding.externalId) {
    throw new ReconciliationOutcomeNotAllowedError(
      finding.kind,
      'refunded',
      'refund_without_vendor_id',
    );
  }
  if (finding.kind !== 'held_deposit') {
    const onLedger = await ledgerDepositOf(txn, finding);
    if (onLedger && !isUncredited(onLedger)) {
      throw new DepositAlreadyOnLedgerError();
    }
  }
  const [marked] = await txn
    .insert(walletRefundedDeposit)
    .values({
      providerName: finding.providerName,
      externalId: finding.externalId,
      findingId: finding.id,
    })
    .onConflictDoNothing()
    .returning({ id: walletRefundedDeposit.id });
  if (!marked) {
    throw new DepositAlreadyRefundedError();
  }
}

async function ledgerDepositOf(
  txn: DrizzleTx,
  { providerName, externalId, transactionId }: WalletReconciliationFindingRow,
): Promise<Pick<WalletTransaction, 'id' | 'status'> | undefined> {
  const byReference = externalId
    ? and(
        eq(walletTransaction.providerName, providerName),
        eq(walletTransaction.providerRefId, externalId),
      )
    : undefined;
  const byId = transactionId ? eq(walletTransaction.id, transactionId) : undefined;
  const [row] = await txn
    .select({ id: walletTransaction.id, status: walletTransaction.status })
    .from(walletTransaction)
    .where(and(eq(walletTransaction.type, 'deposit'), or(byReference, byId)))
    .orderBy(sql`${walletTransaction.providerRefId} is null`)
    .limit(1)
    .for('update');
  return row;
}

export async function refundUncreditedDeposit(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  adminId: User['id'],
): Promise<WalletTransaction['id'] | null> {
  const row = await ledgerDepositOf(txn, finding);
  if (!row) {
    return finding.kind === 'unattributed_deposit'
      ? null
      : recordMissingDepositRefunded(deps, txn, finding, adminId);
  }
  if (row.status === 'pending') {
    await txn
      .update(walletTransaction)
      .set({ status: 'refunded', reviewedBy: adminId, reviewedAt: sql`now()` })
      .where(eq(walletTransaction.id, row.id));
  }
  return row.id;
}

async function recordMissingDepositRefunded(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  adminId: User['id'],
): Promise<WalletTransaction['id'] | null> {
  if (
    !finding.address ||
    !finding.externalId ||
    finding.currency === null ||
    finding.amount === null
  ) {
    return null;
  }
  const userId = await depositAddressOwner(deps.wallet, {
    address: finding.address,
    network: finding.network ?? undefined,
    tag: finding.tag ?? undefined,
  });
  if (!userId) {
    return null;
  }
  return recordRefundedDeposit(deps.wallet, txn, {
    userId,
    adminId,
    amount: finding.amount,
    currency: finding.currency,
    network: finding.network,
    providerName: finding.providerName,
    providerRefId: finding.externalId,
    address: finding.address,
    tag: finding.tag,
    txHash: finding.txHash,
  });
}

export async function markHeldDepositRefunded(
  txn: DrizzleTx,
  depositId: WalletTransaction['id'] | null,
  adminId: User['id'],
): Promise<WalletTransaction['id']> {
  const [refunded] = depositId
    ? await txn
        .update(walletTransaction)
        .set({ status: 'refunded', reviewedBy: adminId, reviewedAt: sql`now()` })
        .where(
          and(
            eq(walletTransaction.id, depositId),
            eq(walletTransaction.type, 'deposit'),
            eq(walletTransaction.status, 'on_hold'),
          ),
        )
        .returning({ id: walletTransaction.id })
    : [];
  if (!refunded) {
    throw new HeldDepositNotFoundError();
  }
  return refunded.id;
}
