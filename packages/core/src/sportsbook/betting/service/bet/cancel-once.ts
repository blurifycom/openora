import type { LedgerDeps, CancelArgs, StepHook, LedgerResult } from './bet.types.js';
import { findBet, findStored, hasOrigin } from './find-bet.js';
import {
  sportsbookBetTransaction,
  type SportsbookBetRow,
  sportsbookBet,
} from '../../schema/index.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { answerStored } from './answer-stored.js';
import { requestFingerprint } from './request-fingerprint.js';
import { transitionRefused } from './bet.errors.js';
import { and, eq } from 'drizzle-orm';
import { type DrizzleTx, isPositiveMoney } from '@openora/core/server';
import { announceBet } from './announce-bet.js';
import { appliedOutcome, betEvent } from './bet.mappers.js';
import { betCurrencyBalance } from './bet-currency-balance.js';
import { creditClosingRound } from './credit-closing-round.js';
import { runLedgerTransaction } from './run-ledger-op.js';
import { stakeToReverse } from './stake-to-reverse.js';

async function markCancelled(tx: DrizzleTx, args: CancelArgs, bet: SportsbookBetRow) {
  const [cancelled] = await tx
    .update(sportsbookBet)
    .set({ status: 'cancelled', cancelledAt: new Date() })
    .where(and(eq(sportsbookBet.id, bet.id), eq(sportsbookBet.status, 'reserved')))
    .returning();
  if (!cancelled) {
    throw transitionRefused(args, 'cancel', bet);
  }
  return cancelled;
}

async function refundStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  cancelled: SportsbookBetRow,
  args: CancelArgs,
) {
  if (!isPositiveMoney(cancelled.cashStake)) {
    return { moves: [], balance: await betCurrencyBalance(deps, tx, cancelled) };
  }
  const refund = await creditClosingRound(deps, tx, {
    bet: cancelled,
    args,
    what: 'a stake refund',
    amount: cancelled.cashStake,
    type: 'bet_reversal',
    reversesTransactionId: (await stakeToReverse(tx, cancelled)).id,
  });
  return { moves: [refund.move], balance: refund.balance };
}

async function cancelKnown(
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
    await sportsbookLocks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'cancel');
    }
    const cancelled = await markCancelled(tx, args, bet);
    const refunded = cancelled.cashStake;
    const { moves, balance } = await refundStake(deps, tx, cancelled, args);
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
      outcome: appliedOutcome(cancelled, balance),
      userId: cancelled.userId,
      moves,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          {
            topic: 'sportsbook.bet.cancelled',
            payload: {
              ...betEvent({ bet: cancelled, providerTxId: args.providerTxId, playerId }),
              reason: args.reason,
              refunded,
            },
          },
          step,
        ),
    };
  });
}

async function cancelUnknown(
  deps: LedgerDeps,
  args: CancelArgs,
): Promise<LedgerResult | 'bet_appeared'> {
  const db = deps.drizzle.db;
  const fingerprint = requestFingerprint({
    kind: 'cancel',
    provider: args.provider,
    providerBetId: args.providerBetId,
    userId: null,
    cancelReason: args.reason,
  });
  const stored = await findStored(db, args);
  if (stored) {
    return answerStored(stored, fingerprint, 'cancel');
  }

  return db.transaction(async (tx) => {
    await sportsbookLocks.lockBet(tx, args.provider, args.providerBetId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'cancel');
    }
    if (await findBet(tx, args)) {
      return 'bet_appeared';
    }
    if (await hasOrigin(tx, args)) {
      throw transitionRefused(args, 'cancel', undefined);
    }
    await tx.insert(sportsbookBetTransaction).values({
      provider: args.provider,
      providerTxId: args.providerTxId,
      providerBetId: args.providerBetId,
      kind: 'cancel',
      fingerprint,
      cancelReason: args.reason,
    });
    return {
      outcome: {
        status: 'applied',
        betId: null,
        betStatus: null,
        betVersion: null,
        balance: null,
        currency: null,
      },
    };
  });
}

export async function cancelOnce(
  deps: LedgerDeps,
  args: CancelArgs,
  step?: StepHook,
): Promise<LedgerResult> {
  const bet = await findBet(deps.drizzle.db, args);
  if (bet) {
    return cancelKnown(deps, args, bet, step);
  }
  const tombstoned = await cancelUnknown(deps, args);
  if (tombstoned !== 'bet_appeared') {
    return tombstoned;
  }
  const appeared = await findBet(deps.drizzle.db, args);
  if (!appeared) {
    throw new Error('sportsbook cancel: a bet seen under its lock is gone');
  }
  return cancelKnown(deps, args, appeared, step);
}
