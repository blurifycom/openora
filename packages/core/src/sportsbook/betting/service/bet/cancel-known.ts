import { and, eq } from 'drizzle-orm';
import { isPositiveMoney } from '@openora/core/server';
import {
  type SportsbookBetRow,
  sportsbookBet,
  sportsbookBetTransaction,
} from '../../schema/index.js';
import { locks } from '../shared/locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { applied } from './applied.js';
import { balanceOf } from './balance-of.js';
import { betEvent } from './bet-event.js';
import { LedgerRaceLost } from './bet.errors.js';
import type { LedgerDeps, CancelArgs, StepHook, LedgerResult, WalletMove } from './bet.types.js';
import { findStored } from './find-stored.js';
import { ledgerMismatch } from './ledger-mismatch.js';
import { raceLostOnReplayMismatch } from './race-lost-on-replay-mismatch.js';
import { requestFingerprint } from './request-fingerprint.js';
import { runLedgerTransaction } from './run-ledger-transaction.js';
import { stakeToReverse } from './stake-to-reverse.js';
import { transitionRefused } from './transition-refused.js';
import { walletRef } from './wallet-ref.js';

export async function cancelKnown(
  deps: LedgerDeps,
  args: CancelArgs,
  bet: SportsbookBetRow,
  step?: StepHook,
): Promise<LedgerResult> {
  const db = deps.drizzle.db;
  const fingerprint = requestFingerprint({
    kind: 'cancel',
    provider: args.provider,
    providerBetId: args.providerBetId,
    userId: bet.userId,
    cancelReason: args.reason,
  });
  const stored = await findStored(db, args);
  if (stored) {
    return answerStored(stored, fingerprint, 'cancel');
  }

  return runLedgerTransaction(deps, db, async (tx) => {
    await locks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'cancel');
    }
    const [cancelled] = await tx
      .update(sportsbookBet)
      .set({ status: 'cancelled', cancelledAt: new Date() })
      .where(and(eq(sportsbookBet.id, bet.id), eq(sportsbookBet.status, 'reserved')))
      .returning();
    if (!cancelled) {
      throw transitionRefused(args, 'cancel', bet);
    }
    const refunded = cancelled.cashStake;
    const moves: WalletMove[] = [];
    let balance: string;
    if (isPositiveMoney(refunded)) {
      const raceLost = (heldBy: string | undefined) =>
        new LedgerRaceLost(
          'a stake refund',
          args,
          { betId: cancelled.id, userId: cancelled.userId },
          heldBy,
        );
      const credit = await raceLostOnReplayMismatch(
        raceLost,
        deps.wallet.credit(tx, {
          userId: cancelled.userId,
          amount: refunded,
          currency: cancelled.currency,
          type: 'bet_reversal',
          allowNewCurrency: true,
          closesRound: true,
          providerRef: walletRef(args),
          reversesTransactionId: (await stakeToReverse(tx, cancelled)).id,
        }),
      );
      if (!credit.ok) {
        throw ledgerMismatch(
          args,
          { betId: cancelled.id, userId: cancelled.userId },
          { move: 'a stake refund', walletRefusal: credit.reason },
        );
      }
      if (!credit.moved) {
        throw raceLost(credit.replayedTransactionId);
      }
      moves.push({
        transactionId: credit.transactionId,
        amount: refunded,
        currency: cancelled.currency,
        type: 'bet_reversal',
        direction: 'credit',
      });
      balance = credit.newBalance;
    } else {
      balance = await balanceOf(deps, tx, cancelled);
    }
    await tx.insert(sportsbookBetTransaction).values({
      provider: args.provider,
      providerTxId: args.providerTxId,
      providerBetId: args.providerBetId,
      betId: cancelled.id,
      userId: cancelled.userId,
      kind: 'cancel',
      amount: refunded,
      betVersion: cancelled.version,
      fingerprint,
      cancelReason: args.reason,
      walletTransactionIds: moves.map((m) => m.transactionId),
      balanceAfter: balance,
      currency: cancelled.currency,
    });
    await step?.(tx, cancelled);
    return {
      outcome: applied(cancelled, balance),
      userId: cancelled.userId,
      moves,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          'sportsbook.bet.cancelled',
          {
            ...betEvent({ bet: cancelled, providerTxId: args.providerTxId, playerId }),
            reason: args.reason,
            refunded,
          },
          step,
        ),
    };
  });
}
