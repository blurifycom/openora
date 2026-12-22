import { type WalletTransactionType, WalletReplayMismatchError } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { LedgerRaceLost, ledgerMismatch } from './bet.errors.js';
import type { BetKey, LedgerDeps, TxKey, WalletMove } from './bet.types.js';
import { emitBonusCompletions } from './emit-bonus-completions.js';
import { walletRef } from './wallet-ref.js';

async function raceLostOnReplayMismatch<T>(
  raceLost: (walletTransactionId: string) => LedgerRaceLost,
  move: Promise<T>,
): Promise<T> {
  try {
    return await move;
  } catch (err) {
    if (err instanceof WalletReplayMismatchError) {
      throw raceLost(err.transactionId);
    }
    throw err;
  }
}

export async function creditClosingRound(
  deps: LedgerDeps,
  tx: DrizzleTx,
  {
    bet,
    args,
    what,
    amount,
    type,
    reversesTransactionId,
  }: {
    bet: SportsbookBetRow;
    args: TxKey & BetKey;
    what: string;
    amount: string;
    type: WalletTransactionType;
    reversesTransactionId: string | undefined;
  },
) {
  const owner = { betId: bet.id, userId: bet.userId };
  const raceLost = (heldBy: string | undefined) => new LedgerRaceLost(what, args, owner, heldBy);
  const credit = await raceLostOnReplayMismatch(
    raceLost,
    deps.wallet.credit(tx, {
      userId: bet.userId,
      amount,
      currency: bet.currency,
      type,
      allowNewCurrency: true,
      closesRound: true,
      providerRef: walletRef(args),
      reversesTransactionId,
    }),
  );
  if (!credit.ok) {
    throw ledgerMismatch(args, owner, { move: what, walletRefusal: credit.reason });
  }
  if (!credit.moved) {
    throw raceLost(credit.replayedTransactionId);
  }
  await emitBonusCompletions(deps, tx, bet, credit.completed);
  const move: WalletMove = {
    transactionId: credit.transactionId,
    amount,
    currency: bet.currency,
    type,
    direction: 'credit',
  };
  return { move, balance: credit.newBalance };
}
