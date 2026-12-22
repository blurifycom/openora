import type { WalletDebitArgs, WalletDebitOutcome } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import type { Wallet } from '../../schema/index.js';
import { writeLedgerRow } from '../ledger-row/write-ledger-row.js';
import { settleRound } from '../turnover-round/settle-round.js';
import type { LedgerRequest } from './assert-replay-matches.js';
import { convertAll } from './convert-all.js';
import { type WalletCommandsDeps, activeTurnover } from './deps.js';
import { replayDebit } from './replay-debit.js';

export async function applyLoss(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    args: { userId, providerRef },
    debitRow,
    available,
    request,
  }: {
    args: WalletDebitArgs;
    debitRow: Wallet & { currency: string };
    available: string;
    request: LedgerRequest;
  },
): Promise<WalletDebitOutcome> {
  const loss = await writeLedgerRow(deps, txn, {
    row: debitRow,
    type: 'loss',
    amount: '0',
    direction: 'debit',
    providerRef,
    balanceAfter: available,
  });
  if (loss.replayed && providerRef) {
    return replayDebit(txn, {
      stored: loss.row,
      ref: providerRef,
      asked: { ...request, amount: '0' },
      debitRow,
      available,
    });
  }
  const closed =
    deps.ports.bonusWagering && providerRef?.externalRoundId
      ? await deps.ports.bonusWagering.closeRound(txn, {
          userId,
          currency: debitRow.currency,
          providerName: providerRef.providerName,
          externalRoundId: providerRef.externalRoundId,
          realBalance: available,
        })
      : { completed: [] };
  const newBalance = await convertAll(deps, txn, {
    debitRow,
    completed: closed.completed,
    balance: available,
  });
  if (providerRef?.externalRoundId) {
    const turnover = activeTurnover(deps);
    if (turnover) {
      await settleRound(turnover, txn, {
        userId,
        walletId: debitRow.id,
        currency: debitRow.currency,
        providerName: providerRef.providerName,
        externalRoundId: providerRef.externalRoundId,
      });
    }
  }
  return {
    ok: true,
    moved: false,
    newBalance,
    currency: debitRow.currency,
    ...(closed.completed.length > 0 ? { completed: closed.completed } : {}),
  };
}
