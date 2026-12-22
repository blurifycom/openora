import { and, eq } from 'drizzle-orm';
import { type DrizzleTx, isPositiveMoney, moneyCompare } from '@openora/core/server';
import {
  type SportsbookBetRow,
  sportsbookBet,
  sportsbookBetTransaction,
} from '../../schema/index.js';
import { writeDebtAudit } from '../debt/write-debt-audit.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { appliedOutcome, betEvent } from './bet.mappers.js';
import type { LedgerDeps, ReopenArgs, StepHook, LedgerResult, WalletMove } from './bet.types.js';
import { findBet, findStored } from './find-bet.js';
import { explainMissingBet } from './explain-missing-bet.js';
import { openVersion } from './open-version.js';
import { requestFingerprint } from './request-fingerprint.js';
import { runLedgerTransaction } from './run-ledger-op.js';
import { transitionRefused, LedgerRaceLost, invalidAmount } from './bet.errors.js';
import { settledReversal, walletRef } from './wallet-ref.js';
import {
  WalletCorrectionExceedsRoundError,
  WalletCorrectionRefConflictError,
} from '@openora/core/contracts';
import { recordDebt } from '../debt/record-debt.js';
import type { DebtChange } from '../shared/shared.types.js';
import { betCurrencyBalance } from './bet-currency-balance.js';

type Reversal = { current: SportsbookBetRow; reopened: SportsbookBetRow; args: ReopenArgs };

type PayoutReversal = {
  moves: WalletMove[];
  collected: string;
  shortfall: string;
  balance: string;
  debtChange: DebtChange | undefined;
};

async function correctPayout(
  deps: LedgerDeps,
  tx: DrizzleTx,
  { current, args }: Pick<Reversal, 'current' | 'args'>,
  type: 'bet' | 'win_reversal',
) {
  const owner = { betId: current.id, userId: current.userId };
  const correction = await deps.wallet
    .correctionDebit(tx, {
      userId: current.userId,
      amount: current.payoutTotal,
      currency: current.currency,
      type,
      providerRef: walletRef(args),
    })
    .catch((err: unknown) => {
      if (err instanceof WalletCorrectionRefConflictError) {
        throw new LedgerRaceLost('a correction', args, owner, err.transactionId);
      }
      if (err instanceof WalletCorrectionExceedsRoundError) {
        throw invalidAmount(
          args,
          { reversed: current.payoutTotal, available: err.available, type },
          owner,
        );
      }
      throw err;
    });
  if (!correction.moved && moneyCompare(correction.collected, '0') > 0) {
    throw new LedgerRaceLost('a correction', args, owner, correction.replayedTransactionId);
  }
  return correction;
}

async function reversePayout(
  deps: LedgerDeps,
  tx: DrizzleTx,
  { current, reopened, args }: Reversal,
): Promise<PayoutReversal> {
  if (!isPositiveMoney(current.payoutTotal)) {
    const balance = await betCurrencyBalance(deps, tx, reopened);
    return { moves: [], collected: '0', shortfall: '0', balance, debtChange: undefined };
  }
  const type =
    current.result === 'void' && isPositiveMoney(current.cashStake) ? 'bet' : 'win_reversal';
  const correction = await correctPayout(deps, tx, { current, args }, type);
  const { collected, shortfall } = correction;
  const moves: WalletMove[] = correction.moved
    ? [
        {
          transactionId: correction.transactionId,
          amount: collected,
          currency: current.currency,
          type,
          direction: 'debit',
        },
      ]
    : [];
  const debtChange = isPositiveMoney(shortfall)
    ? await recordDebt(deps.debts, tx, {
        userId: current.userId,
        currency: current.currency,
        shortfall,
        betId: current.id,
        type,
        finding: {
          kind: 'debt_recorded',
          dedupeKey: `debt_recorded:${args.provider}:${args.providerTxId}`,
          provider: args.provider,
          betId: current.id,
          userId: current.userId,
          detail: {
            providerTxId: args.providerTxId,
            reversed: current.payoutTotal,
            collected,
            shortfall,
          },
        },
      })
    : undefined;
  return { moves, collected, shortfall, balance: correction.newBalance, debtChange };
}

async function reopenSettledStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
  args: ReopenArgs,
): Promise<void> {
  if (
    !deps.wagerTracking?.reopenSettledWager ||
    bet.result === 'void' ||
    !isPositiveMoney(bet.cashStake)
  ) {
    return;
  }
  await deps.wagerTracking.reopenSettledWager(tx, settledReversal(bet, args));
}

async function markReopened(tx: DrizzleTx, current: SportsbookBetRow, args: ReopenArgs) {
  const [reopened] = await tx
    .update(sportsbookBet)
    .set({
      status: 'accepted',
      version: current.version + 1,
      result: null,
      payoutTotal: '0',
      promotionPaid: '0',
      settledAt: null,
    })
    .where(
      and(
        eq(sportsbookBet.id, current.id),
        eq(sportsbookBet.status, 'settled'),
        eq(sportsbookBet.version, current.version),
      ),
    )
    .returning();
  if (!reopened) {
    throw transitionRefused(args, 'reopen', current);
  }
  return reopened;
}

export async function reopenOnce(
  deps: LedgerDeps,
  args: ReopenArgs,
  step?: StepHook,
): Promise<LedgerResult> {
  const db = deps.drizzle.db;
  const bet = await findBet(db, args);
  const fingerprint = requestFingerprint({
    kind: 'reopen',
    provider: args.provider,
    providerBetId: args.providerBetId,
    userId: bet?.userId ?? null,
    version: args.expectedVersion,
  });
  const stored = await findStored(db, args);
  if (stored) {
    return answerStored(stored, fingerprint, 'reopen');
  }
  if (!bet) {
    throw await explainMissingBet(db, args, 'reopen');
  }

  return runLedgerTransaction(deps, db, async (tx) => {
    await sportsbookLocks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'reopen');
    }
    const current = await openVersion(tx, { bet, status: 'settled', args, kind: 'reopen' });
    const reopened = await markReopened(tx, current, args);
    const { moves, collected, shortfall, balance, debtChange } = await reversePayout(deps, tx, {
      current,
      reopened,
      args,
    });
    await tx.insert(sportsbookBetTransaction).values({
      provider: args.provider,
      providerTxId: args.providerTxId,
      providerBetId: args.providerBetId,
      betId: reopened.id,
      userId: reopened.userId,
      kind: 'reopen',
      amount: collected,
      promotionAmount: current.promotionPaid,
      betVersion: reopened.version,
      fingerprint,
      walletTransactionIds: moves.map((m) => m.transactionId),
      balanceAfter: balance,
      currency: reopened.currency,
    });
    if (debtChange) {
      await writeDebtAudit(deps.debts, tx, debtChange);
    }
    await reopenSettledStake(deps, tx, current, args);
    await step?.(tx, reopened);
    return {
      outcome: appliedOutcome(reopened, balance),
      userId: reopened.userId,
      moves,
      debt: debtChange,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          {
            topic: 'sportsbook.bet.reopened',
            payload: {
              ...betEvent({ bet: reopened, providerTxId: args.providerTxId, playerId }),
              collected,
              shortfall,
            },
          },
          step,
        ),
    };
  });
}
