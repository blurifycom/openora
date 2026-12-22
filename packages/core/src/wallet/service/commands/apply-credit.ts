import { eq } from 'drizzle-orm';
import type { WalletCreditArgs, WALLET_TRANSFER_CREDIT_KINDS } from '@openora/core/contracts';
import { type DrizzleDb, moneyCompare } from '@openora/core/server';
import { type Wallet, type WalletTransaction, walletTransaction } from '../../schema/index.js';
import { assertCorrects, assertRoundCovers } from '../ledger-row/assert-corrects.js';
import { writeLedgerRow } from '../ledger-row/write-ledger-row.js';
import { writeTransferCreditRow } from '../ledger-row/write-transfer-credit-row.js';
import { balanceKey } from '../shared/balance-key.js';
import { creditWalletBalance, stampBalanceAfter } from '../shared/credit-wallet-balance.js';
import { readWalletBalanceForUpdate } from '../shared/read-wallet-balance.js';
import { addCredit } from '../turnover/add-requirement.js';
import { reverseStake } from '../turnover-round/reverse-stake.js';
import { settleRound } from '../turnover-round/settle-round.js';
import { type LedgerRequest, assertReplayMatches } from './assert-replay-matches.js';
import { WalletCreditFailedError } from './commands.errors.js';
import { type WalletCommandsDeps, activeTurnover } from './deps.js';

type CreditMove = {
  args: WalletCreditArgs;
  creditRow: Wallet & { currency: string };
  cashTransfer: (typeof WALLET_TRANSFER_CREDIT_KINDS)[number] | null;
};

function writeCreditRow(
  deps: WalletCommandsDeps,
  sp: DrizzleDb,
  { args, creditRow, cashTransfer }: CreditMove,
) {
  const { amount, type, providerRef, reversesTransactionId } = args;
  if (cashTransfer !== null && providerRef) {
    return writeTransferCreditRow(deps, {
      txn: sp,
      row: creditRow,
      type: cashTransfer,
      amount,
      providerRef,
    });
  }
  return writeLedgerRow(deps, sp, {
    row: creditRow,
    type,
    amount,
    direction: 'credit',
    providerRef,
    ...(type === 'bet_reversal' || type === 'fee_refund'
      ? { reversedTransactionId: reversesTransactionId }
      : {}),
  });
}

async function settleBonusCredit(
  deps: WalletCommandsDeps,
  sp: DrizzleDb,
  {
    args: { userId, amount, currency, type, providerRef, closesRound },
    realBalance,
  }: { args: WalletCreditArgs; realBalance: string },
) {
  if (
    !deps.ports.bonusWagering ||
    !providerRef?.externalRoundId ||
    (type !== 'win' && type !== 'bet_reversal')
  ) {
    return { realShare: amount, completed: [] };
  }
  return deps.ports.bonusWagering.settle(sp, {
    userId,
    currency: balanceKey(currency),
    amount,
    providerName: providerRef.providerName,
    externalRoundId: providerRef.externalRoundId,
    kind: type,
    realBalance,
    ...(closesRound ? { final: true } : {}),
  });
}

async function recordCreditTurnover(
  deps: WalletCommandsDeps,
  sp: DrizzleDb,
  {
    args: { userId, amount, type, providerRef, reversesTransactionId, closesRound },
    creditRow,
    cashTransfer,
    ledgerRowId,
  }: CreditMove & { ledgerRowId: WalletTransaction['id'] },
) {
  const turnover = activeTurnover(deps);
  if (cashTransfer !== null) {
    if (turnover) {
      await addCredit(turnover, sp, {
        userId,
        kind: cashTransfer,
        sourceRef: ledgerRowId,
        currency: creditRow.currency,
        amount,
      });
    }
  }
  if (turnover && type === 'bet_reversal' && providerRef) {
    await reverseStake(turnover, sp, {
      userId,
      walletId: creditRow.id,
      currency: creditRow.currency,
      providerName: providerRef.providerName,
      externalRoundId: providerRef.externalRoundId,
      ledgerRowId,
      amount,
      reversesTransactionId,
    });
  }
  if (
    turnover &&
    closesRound &&
    providerRef?.externalRoundId &&
    (type === 'win' || type === 'bet_reversal')
  ) {
    await settleRound(turnover, sp, {
      userId,
      walletId: creditRow.id,
      currency: creditRow.currency,
      providerName: providerRef.providerName,
      externalRoundId: providerRef.externalRoundId,
    });
  }
}

export async function applyCredit(deps: WalletCommandsDeps, sp: DrizzleDb, move: CreditMove) {
  const { args, creditRow } = move;
  const { amount, currency, type, providerRef, reversesTransactionId } = args;
  const request: LedgerRequest = {
    walletId: creditRow.id,
    type,
    direction: 'credit',
    amount,
    currency: creditRow.currency,
    externalRoundId: providerRef?.externalRoundId,
    ...(type === 'fee_refund' ? { reversesTransactionId } : {}),
  };
  if ((type === 'bet_reversal' || type === 'fee_refund') && reversesTransactionId) {
    await assertCorrects(sp, creditRow.id, reversesTransactionId, {
      type,
      amount,
      currency: creditRow.currency,
      providerRef,
    });
  }
  const { row: ledgerRow, replayed } = await writeCreditRow(deps, sp, move);
  if (replayed && providerRef) {
    assertReplayMatches(ledgerRow, request, providerRef);
    return { replayedId: ledgerRow.id };
  }
  if (type === 'bet_reversal' && providerRef?.externalRoundId) {
    await assertRoundCovers(sp, creditRow.id, creditRow.currency, {
      ...providerRef,
      externalRoundId: providerRef.externalRoundId,
    });
  }

  const realBalance = await readWalletBalanceForUpdate(sp, creditRow.id, balanceKey(currency));
  const settlement = await settleBonusCredit(deps, sp, { args, realBalance });

  const [credited] = await creditWalletBalance(sp, creditRow.id, currency, settlement.realShare);
  if (!credited) {
    throw new WalletCreditFailedError(creditRow.id, currency);
  }
  await stampBalanceAfter(sp, ledgerRow.id, credited.amount);
  await recordCreditTurnover(deps, sp, { ...move, ledgerRowId: ledgerRow.id });
  if (moneyCompare(settlement.realShare, amount) !== 0) {
    await sp
      .update(walletTransaction)
      .set({ realShare: settlement.realShare })
      .where(eq(walletTransaction.id, ledgerRow.id));
  }
  return {
    ledgerRow,
    realShare: settlement.realShare,
    newBalance: credited.amount,
    completed: settlement.completed,
  };
}
