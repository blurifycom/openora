import {
  type Uuid,
  type WalletTransactionType,
  type WalletProviderRef,
  type WagerContext,
  isWagerRtp,
} from '@openora/core/contracts';
import { type DrizzleDb, moneyCompare } from '@openora/core/server';
import type { ManualAdjustmentDirection } from '../../contract/index.js';
import { type WalletTransaction, walletTransaction } from '../../schema/index.js';
import type { WalletCommandsDeps } from '../commands/deps.js';
import { balanceKey } from '../shared/balance-key.js';
import { railFor } from '../shared/payment-adapter-for.js';
import { providerRefCondition } from '../shared/provider-ref-condition.js';
import type { TurnoverStakeStamp } from '../turnover/turnover.types.js';

export async function auditSignificantAmount(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    action,
    userId,
    ledgerRow,
    balance,
  }: {
    action: 'wallet.large_bet.recorded' | 'wallet.large_win.recorded' | 'wallet.large_fee.recorded';
    userId: Uuid;
    ledgerRow: WalletTransaction;
    balance: { before: string; after: string };
  },
): Promise<void> {
  const threshold = deps.significantAmountThresholds.get(balanceKey(ledgerRow.currency));
  if (threshold === undefined || moneyCompare(ledgerRow.amount, threshold) < 0) {
    return;
  }
  await deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action,
    resourceType: 'wallet_transaction',
    resourceId: ledgerRow.id,
    before: { balance: balance.before },
    after: {
      userId,
      amount: ledgerRow.amount,
      currency: ledgerRow.currency,
      balance: balance.after,
      threshold,
      providerName: ledgerRow.providerName,
      providerRefId: ledgerRow.providerRefId,
      externalRoundId: ledgerRow.externalRoundId,
    },
  });
}

export async function writeLedgerRow(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    row,
    type,
    amount,
    direction,
    providerRef,
    balanceAfter,
    correctionRequestedAmount,
    wager,
    realShare,
    reversedTransactionId,
    turnover,
  }: {
    row: { id: string; currency: string };
    type: WalletTransactionType;
    amount: string;
    direction: ManualAdjustmentDirection;
    providerRef?: WalletProviderRef;
    balanceAfter?: string;
    correctionRequestedAmount?: string;
    wager?: WagerContext;
    realShare?: string;
    reversedTransactionId?: WalletTransaction['id'];
    turnover?: TurnoverStakeStamp | null;
  },
): Promise<{ row: WalletTransaction; replayed: boolean }> {
  const insertQuery = txn.insert(walletTransaction).values({
    walletId: row.id,
    type,
    amount,
    currency: row.currency,
    balanceAfter,
    status: 'completed',
    direction,
    rail: railFor(row.currency, deps.ports.platformConfig?.wallet?.cryptoCurrencies),
    providerName: providerRef?.providerName,
    providerRefId: providerRef?.providerRefId,
    externalRoundId: providerRef?.externalRoundId,
    correctionRequestedAmount,
    realShare,
    reversedTransactionId,
    turnoverContribution: turnover?.contribution,
    turnoverState: turnover?.state,
    wagerProduct: wager?.product,
    wagerRtp: wager?.rtp !== undefined && isWagerRtp(wager.rtp) ? wager.rtp : undefined,
    metadata:
      providerRef?.responseSnapshot !== undefined
        ? JSON.stringify(providerRef.responseSnapshot)
        : undefined,
  });

  if (!providerRef) {
    const [inserted] = await insertQuery.returning();
    if (!inserted) {
      throw new Error('wallet ledger row: insert returned no row');
    }
    return { row: inserted, replayed: false };
  }

  const [inserted] = await insertQuery.onConflictDoNothing().returning();
  if (inserted) {
    return { row: inserted, replayed: false };
  }

  const existing = await findByProviderRef(txn, providerRef);
  if (!existing) {
    throw new Error(
      `wallet ledger row: idempotency conflict but no row found (provider=${providerRef.providerName} ref=${providerRef.providerRefId})`,
    );
  }
  return { row: existing, replayed: true };
}

export async function findByProviderRef(
  txn: DrizzleDb,
  providerRef: WalletProviderRef,
): Promise<WalletTransaction | undefined> {
  const [row] = await txn
    .select()
    .from(walletTransaction)
    .where(providerRefCondition(providerRef.providerName, providerRef.providerRefId));
  return row;
}
