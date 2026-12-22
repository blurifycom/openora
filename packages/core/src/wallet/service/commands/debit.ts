import { eq } from 'drizzle-orm';
import type { WalletDebitArgs, WalletDebitOutcome } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { wallet } from '../../schema/index.js';
import { findByProviderRef, auditSignificantAmount } from '../ledger-row/write-ledger-row.js';
import { balanceKey } from '../shared/balance-key.js';
import { readWalletBalanceForUpdate } from '../shared/read-wallet-balance.js';
import { applyDebit } from './apply-debit.js';
import { applyLoss } from './apply-loss.js';
import { assertDebitAllowed, assertSpendAllowed } from './assert-debit-allowed.js';
import type { LedgerRequest } from './assert-replay-matches.js';
import { DebitRefused } from './commands.errors.js';
import type { WalletCommandsDeps } from './deps.js';
import { replayDebit } from './replay-debit.js';

export async function debit(
  deps: WalletCommandsDeps,
  tx: unknown,
  args: WalletDebitArgs,
): Promise<WalletDebitOutcome> {
  const txn = tx as DrizzleDb;
  const { userId, amount, type, currency, providerRef } = args;
  await assertDebitAllowed(deps, txn, args);

  const [row] = await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update');
  if (!row) {
    return { ok: false, available: '0' };
  }

  const debitCurrency = balanceKey(currency ?? row.currency);
  const debitRow = { ...row, currency: debitCurrency };

  const available = await readWalletBalanceForUpdate(txn, row.id, debitCurrency);

  const request: LedgerRequest = {
    walletId: row.id,
    type,
    direction: 'debit',
    amount,
    currency: currency === undefined ? undefined : debitCurrency,
    externalRoundId: providerRef?.externalRoundId,
  };
  if (type === 'loss') {
    return applyLoss(deps, txn, { args, debitRow, available, request });
  }

  const stored = providerRef && (await findByProviderRef(txn, providerRef));
  if (stored) {
    return replayDebit(txn, {
      stored,
      ref: providerRef,
      asked: request,
      debitRow,
      available,
    });
  }
  await assertSpendAllowed(deps, txn, {
    userId,
    amount,
    type,
    currency: currency ?? row.currency,
  });

  const move = await txn
    .transaction((sp) => applyDebit(deps, sp, { args, debitRow, available }))
    .catch((error: unknown) => {
      if (error instanceof DebitRefused) {
        return error;
      }
      throw error;
    });
  if (move instanceof DebitRefused) {
    return { ok: false, available: move.available };
  }
  const { wagered, ledgerRow, debitedBalance } = move;
  if (type === 'bet' || type === 'fee') {
    await auditSignificantAmount(deps, txn, {
      action: type === 'bet' ? 'wallet.large_bet.recorded' : 'wallet.large_fee.recorded',
      userId,
      ledgerRow,
      balance: { before: available, after: debitedBalance },
    });
  }

  const moved = {
    ok: true,
    moved: true,
    transactionId: ledgerRow.id,
    newBalance: debitedBalance,
    currency: debitCurrency,
  } as const;
  if (!wagered) {
    return moved;
  }

  return {
    ...moved,
    bonusSpent: wagered.bonusSpent,
    bonusBalance: wagered.bonusBalanceAfter,
    wagerTrackingCredits: wagered.walletCredits,
  };
}
