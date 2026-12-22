import {
  type WalletTransactionType,
  WALLET_LOCK_EXEMPT_DEBIT_TYPES,
  type WalletDebitArgs,
  MaxBetExceededError,
  WalletReplayMismatchError,
} from '@openora/core/contracts';
import { type DrizzleDb, moneyAdd, moneySubtract, moneyCompare } from '@openora/core/server';
import type { Wallet } from '../../schema/index.js';
import { writeLedgerRow } from '../ledger-row/write-ledger-row.js';
import { debitWalletBalance } from '../shared/debit-wallet-balance.js';
import { assertOutflow } from '../turnover/assert-outflow.js';
import { stakeStamp, countStake } from '../turnover-round/stake-stamp.js';
import { DebitRefused } from './commands.errors.js';
import { type WalletCommandsDeps, activeTurnover } from './deps.js';

type DebitMove = {
  args: WalletDebitArgs;
  debitRow: Wallet & { currency: string };
  available: string;
};

const isLockExemptDebit = (type: WalletTransactionType): boolean =>
  (WALLET_LOCK_EXEMPT_DEBIT_TYPES as readonly WalletTransactionType[]).includes(type);

async function wagerBonus(
  deps: WalletCommandsDeps,
  sp: DrizzleDb,
  { args: { userId, amount, type, providerRef, context }, debitRow, available }: DebitMove,
) {
  const wagered =
    type === 'bet' && deps.ports.bonusWagering && context && providerRef?.externalRoundId
      ? await deps.ports.bonusWagering.wager(sp, {
          userId,
          currency: debitRow.currency,
          stake: amount,
          realAvailable: available,
          context,
          providerName: providerRef.providerName,
          externalRoundId: providerRef.externalRoundId,
        })
      : undefined;
  if (wagered && !wagered.ok) {
    if (wagered.reason === 'max_bet_exceeded') {
      throw new MaxBetExceededError(amount, wagered.maxBet, wagered.roundStake);
    }
    if (wagered.reason === 'restricted_funds') {
      throw new DebitRefused(wagered.permitted);
    }
    throw new DebitRefused(moneyAdd(available, wagered.bonusAvailable));
  }
  return wagered;
}

async function releaseOutflow(
  deps: WalletCommandsDeps,
  sp: DrizzleDb,
  {
    args: { userId, amount, type, providerRef },
    currency,
    balanceAfter,
  }: { args: WalletDebitArgs; currency: string; balanceAfter: string },
): Promise<void> {
  if (isLockExemptDebit(type)) {
    return;
  }
  const outflow = { userId, currency, amount, balanceAfter };
  await deps.ports.bonusFundLocks?.onOutflow(
    sp,
    type === 'withdrawal'
      ? {
          ...outflow,
          outflow: 'withdrawal',
          actor: { id: userId, isAdmin: false },
          note: `withdrawal ${providerRef?.providerRefId ?? ''}`.trim(),
          acknowledgedGrantIds: [],
        }
      : { ...outflow, outflow: type === 'swap_out' ? 'swap' : 'transfer' },
  );
  if (type !== 'swap_out') {
    const turnover = activeTurnover(deps);
    if (turnover) {
      await assertOutflow(turnover, sp, {
        userId,
        outflow: type === 'withdrawal' ? 'withdrawal' : 'transfer',
      });
    }
  }
}

async function writeDebitRow(
  deps: WalletCommandsDeps,
  sp: DrizzleDb,
  {
    args: { userId, amount, type, providerRef, context },
    debitRow,
    realPart,
    balanceAfter,
  }: DebitMove & { realPart: string; balanceAfter: string },
) {
  const turnover = activeTurnover(deps);
  const stake =
    type === 'bet' && turnover
      ? await stakeStamp(turnover, sp, {
          userId,
          product: context?.product,
          currency: debitRow.currency,
          realPart,
        })
      : null;
  const { row: ledgerRow, replayed } = await writeLedgerRow(deps, sp, {
    row: debitRow,
    type,
    amount,
    direction: 'debit',
    providerRef,
    balanceAfter,
    ...(type === 'bet' ? { wager: context, realShare: realPart, turnover: stake } : {}),
  });
  if (replayed && providerRef) {
    throw new WalletReplayMismatchError(
      providerRef.providerName,
      providerRef.providerRefId,
      ledgerRow.id,
    );
  }
  if (stake?.state === 'counted') {
    if (turnover) {
      await countStake(turnover, sp, stake);
    }
  }
  return ledgerRow;
}

export async function applyDebit(deps: WalletCommandsDeps, sp: DrizzleDb, move: DebitMove) {
  const { args, debitRow, available } = move;
  const { amount, type } = args;
  const wagered = await wagerBonus(deps, sp, move);
  const realPart = wagered ? moneySubtract(amount, wagered.bonusSpent) : amount;

  const debited =
    type === 'bet' && moneyCompare(realPart, '0') <= 0
      ? [{ amount: available }]
      : await debitWalletBalance(
          sp,
          debitRow.id,
          debitRow.currency,
          type === 'bet' ? realPart : amount,
        );
  const debitedBalance = debited[0]?.amount;
  if (debitedBalance === undefined) {
    throw new DebitRefused(available);
  }
  await releaseOutflow(deps, sp, {
    args,
    currency: debitRow.currency,
    balanceAfter: debitedBalance,
  });
  const ledgerRow = await writeDebitRow(deps, sp, {
    ...move,
    realPart,
    balanceAfter: debitedBalance,
  });
  return { wagered, ledgerRow, debitedBalance };
}
