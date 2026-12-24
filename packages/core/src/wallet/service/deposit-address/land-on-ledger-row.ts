import { and, eq, sql } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER, type User } from '@openora/core/contracts';
import { type DrizzleTx, moneyEquals } from '@openora/core/server';
import { type WalletTransaction, wallet, walletTransaction } from '../../schema/index.js';
import { depositHoldReason } from '../deposit/deposit-hold-reason.js';
import type { DepositEvent, DepositOwner } from '../deposit/deposit.types.js';
import { settleDepositFindings } from '../deposit/settle-deposit-findings.js';
import {
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import type { WalletDeps } from '../shared/deps.js';
import { applyLandedDeposit } from './apply-landed-deposit.js';

export type DepositLanding =
  | { refusal: null; owner: DepositOwner; transactionId: WalletTransaction['id'] }
  | { refusal: string; owner?: DepositOwner; transactionId?: WalletTransaction['id'] };

type LedgerDeposit = Pick<
  WalletTransaction,
  'id' | 'status' | 'amount' | 'currency' | 'network' | 'walletId' | 'providerName'
> & { userId: User['id'] };

const SETTLED_REFUSAL: Partial<Record<WalletTransaction['status'], string>> = {
  on_hold: 'it is held for review',
  refunded: 'it was already refunded',
};

export async function findLedgerDeposit(
  txn: DrizzleTx,
  providerName: string,
  externalId: DepositEvent['externalId'],
): Promise<LedgerDeposit | undefined> {
  const [row] = await txn
    .select({
      id: walletTransaction.id,
      status: walletTransaction.status,
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
      network: walletTransaction.network,
      walletId: walletTransaction.walletId,
      providerName: walletTransaction.providerName,
      userId: wallet.userId,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(walletTransaction.providerName, providerName),
        eq(walletTransaction.providerRefId, externalId),
        eq(walletTransaction.type, 'deposit'),
      ),
    )
    .for('update', { of: walletTransaction });
  return row;
}

export async function landOnLedgerRow(
  deps: WalletDeps,
  txn: DrizzleTx,
  event: DepositEvent,
  row: LedgerDeposit,
): Promise<DepositLanding> {
  const owner = {
    userId: row.userId,
    providerName: row.providerName ?? DEFAULT_PAYMENT_PROVIDER,
    network: row.network,
  };
  const landed = { owner, transactionId: row.id };
  if (row.status === 'completed') {
    return { ...landed, refusal: null };
  }
  const settled = SETTLED_REFUSAL[row.status];
  if (settled) {
    return { ...landed, refusal: settled };
  }
  const disagreement = disagreementWith(event, row);
  if (disagreement) {
    await recordReconciliationFindingInTransaction(
      txn,
      {
        runId: OUT_OF_CYCLE_RUN_ID,
        providerName: owner.providerName,
        kind: disagreement.kind,
        currency: event.currency,
        network: event.network ?? row.network,
        amount: event.amount,
        address: event.address,
        tag: event.tag ?? null,
        txHash: event.txHash,
        sourceAddress: event.sourceAddress ?? null,
        externalId: event.externalId,
        transactionId: row.id,
        detail: disagreement.detail,
      },
      deps.audit,
    );
    return { ...landed, refusal: disagreement.detail };
  }
  const holdReason = await confirmWaitingDeposit(deps, txn, { event, owner, row });
  return { ...landed, refusal: holdReason === null ? null : 'it is held for review' };
}

function disagreementWith(event: DepositEvent, row: LedgerDeposit) {
  if (row.currency.toUpperCase() !== event.currency.toUpperCase()) {
    return {
      kind: 'currency_mismatch' as const,
      detail: `ledger currency ${row.currency}, provider reported ${event.currency}`,
    };
  }
  if (!moneyEquals(row.amount, event.amount)) {
    return {
      kind: 'amount_mismatch' as const,
      detail: `ledger amount ${row.amount}, provider reported ${event.amount}`,
    };
  }
  return row.status === 'pending'
    ? null
    : {
        kind: 'missing_deposit' as const,
        detail: `the money landed while ledger row ${row.id} was already ${row.status}`,
      };
}

async function confirmWaitingDeposit(
  deps: WalletDeps,
  txn: DrizzleTx,
  { event, owner, row }: { event: DepositEvent; owner: DepositOwner; row: LedgerDeposit },
): Promise<string | null> {
  const holdReason = await depositHoldReason(deps, txn, row.userId, row);
  await txn
    .update(walletTransaction)
    .set({
      status: holdReason === null ? 'completed' : 'on_hold',
      reviewReason: holdReason,
      txHash: sql`coalesce(${walletTransaction.txHash}, ${event.txHash})`,
    })
    .where(eq(walletTransaction.id, row.id));
  await applyLandedDeposit(
    deps,
    txn,
    {
      event: { ...event, amount: row.amount, currency: row.currency },
      owner,
      playerId: await deps.identityReader.getPlayerIdByUserId(row.userId, txn),
    },
    { transactionId: row.id, walletId: row.walletId, holdReason },
  );
  await settleDepositFindings(deps, txn, {
    providerName: owner.providerName,
    externalId: event.externalId,
    transactionId: row.id,
    amount: row.amount,
    currency: row.currency,
  });
  return holdReason;
}
