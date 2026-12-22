import {
  type WalletCorrectionDebitArgs,
  type WalletCorrectionDebitOutcome,
  WALLET_CORRECTION_DEBIT_TYPES,
  WalletCorrectionTypeError,
  WalletCommandAmountError,
  WalletCorrectionRoundError,
  WalletCorrectionExceedsRoundError,
  WalletCorrectionRefConflictError,
} from '@openora/core/contracts';
import {
  type DrizzleDb,
  isPositiveMoney,
  moneyCompare,
  moneySubtract,
  moneyAdd,
} from '@openora/core/server';
import { roundCorrectable } from '../ledger-row/assert-corrects.js';
import { auditSubject } from '../ledger-row/audit-subject.js';
import { selectWallet } from '../ledger-row/lock-wallets.js';
import { findByProviderRef, writeLedgerRow } from '../ledger-row/write-ledger-row.js';
import { balanceKey } from '../shared/balance-key.js';
import { readWalletBalance, collectWalletBalance } from '../shared/read-wallet-balance.js';
import type { WalletCommandsDeps } from './deps.js';

export async function correctionDebit(
  deps: WalletCommandsDeps,
  tx: unknown,
  { userId, amount, currency, type, providerRef }: WalletCorrectionDebitArgs,
): Promise<WalletCorrectionDebitOutcome> {
  const txn = tx as DrizzleDb;

  if (!WALLET_CORRECTION_DEBIT_TYPES.includes(type)) {
    throw new WalletCorrectionTypeError(type);
  }
  if (!isPositiveMoney(amount)) {
    throw new WalletCommandAmountError('correction debit', amount);
  }
  if (!providerRef.externalRoundId) {
    throw new WalletCorrectionRoundError(providerRef.providerName, providerRef.providerRefId);
  }

  const key = balanceKey(currency);
  const row = await selectWallet(txn, userId, true);
  if (!row) {
    throw new WalletCorrectionExceedsRoundError(
      providerRef.providerName,
      providerRef.externalRoundId,
      type,
      amount,
      '0',
    );
  }

  const replayed = await findByProviderRef(txn, providerRef);
  if (replayed) {
    if (
      replayed.correctionRequestedAmount === null ||
      replayed.walletId !== row.id ||
      replayed.type !== type ||
      replayed.direction !== 'debit' ||
      replayed.currency !== key ||
      replayed.externalRoundId !== providerRef.externalRoundId ||
      moneyCompare(amount, replayed.correctionRequestedAmount) !== 0
    ) {
      throw new WalletCorrectionRefConflictError(
        providerRef.providerName,
        providerRef.providerRefId,
        replayed.id,
      );
    }
    return {
      moved: false,
      replayedTransactionId: replayed.id,
      collected: replayed.amount,
      shortfall: moneySubtract(amount, replayed.amount),
      newBalance: await readWalletBalance(txn, row.id, key),
    };
  }

  const available = await roundCorrectable(txn, row.id, key, type, providerRef);
  if (moneyCompare(amount, available) > 0) {
    throw new WalletCorrectionExceedsRoundError(
      providerRef.providerName,
      providerRef.externalRoundId,
      type,
      amount,
      available,
    );
  }

  const { outcome, ledgerRowId } = await txn.transaction(async (sp) => {
    const taken = await collectWalletBalance(sp, row.id, key, amount);
    const collected = taken?.collected ?? '0';

    const { row: ledgerRow, replayed: raced } = await writeLedgerRow(deps, sp, {
      row: { id: row.id, currency: key },
      type,
      amount: collected,
      direction: 'debit',
      providerRef,
      balanceAfter: taken?.balance,
      correctionRequestedAmount: amount,
      realShare: collected,
    });
    if (raced) {
      throw new WalletCorrectionRefConflictError(
        providerRef.providerName,
        providerRef.providerRefId,
        ledgerRow.id,
      );
    }

    const shortfall = moneySubtract(amount, collected);
    const result: WalletCorrectionDebitOutcome = taken
      ? {
          moved: true,
          transactionId: ledgerRow.id,
          collected,
          shortfall,
          newBalance: taken.balance,
        }
      : {
          moved: false,
          collected,
          shortfall,
          newBalance: await readWalletBalance(sp, row.id, key),
        };
    return { outcome: result, ledgerRowId: ledgerRow.id };
  });

  await deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'wallet.correction.debited',
    ...(await auditSubject(deps, txn, {
      userId,
      resourceType: 'wallet_transaction',
      resourceId: ledgerRowId,
    })),
    before: { balance: moneyAdd(outcome.newBalance, outcome.collected), currency: key },
    after: {
      transactionId: ledgerRowId,
      balance: outcome.newBalance,
      currency: key,
      userId,
      type,
      requested: amount,
      collected: outcome.collected,
      shortfall: outcome.shortfall,
      providerName: providerRef.providerName,
      providerRefId: providerRef.providerRefId,
      externalRoundId: providerRef.externalRoundId,
    },
  });
  return outcome;
}
