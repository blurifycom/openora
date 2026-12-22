import { and, eq } from 'drizzle-orm';
import {
  WalletCorrectionRefConflictError,
  WalletCorrectionExceedsRoundError,
} from '@openora/core/contracts';
import { isPositiveMoney, moneyCompare } from '@openora/core/server';
import { sportsbookBet, sportsbookBetTransaction } from '../../schema/index.js';
import { type DebtChange } from '../shared/shared.types.js';
import { recordDebt } from '../debt/record-debt.js';
import { writeDebtAudit } from '../debt/write-debt-audit.js';
import { locks } from '../shared/locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { applied } from './applied.js';
import { balanceOf } from './balance-of.js';
import { betEvent } from './bet-event.js';
import { LedgerRefusal, LedgerRaceLost } from './bet.errors.js';
import type { LedgerDeps, ReopenArgs, StepHook, LedgerResult, WalletMove } from './bet.types.js';
import { findBet } from './find-bet.js';
import { findStored } from './find-stored.js';
import { hasOrigin } from './has-origin.js';
import { invalidAmount } from './invalid-amount.js';
import { openVersion } from './open-version.js';
import { reopenSettledStake } from './reopen-settled-stake.js';
import { requestFingerprint } from './request-fingerprint.js';
import { runLedgerTransaction } from './run-ledger-transaction.js';
import { transitionRefused } from './transition-refused.js';
import { walletRef } from './wallet-ref.js';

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
    throw (await hasOrigin(db, args))
      ? transitionRefused(args, 'reopen', undefined)
      : new LedgerRefusal('bet_not_found');
  }

  return runLedgerTransaction(deps, db, async (tx) => {
    await locks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'reopen');
    }
    const current = await openVersion(tx, { bet, status: 'settled', args, kind: 'reopen' });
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

    const moves: WalletMove[] = [];
    let collected = '0';
    let shortfall = '0';
    let balance: string;
    let debtChange: DebtChange | undefined;
    if (isPositiveMoney(current.payoutTotal)) {
      const type =
        current.result === 'void' && isPositiveMoney(current.cashStake) ? 'bet' : 'win_reversal';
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
      ({ collected, shortfall } = correction);
      balance = correction.newBalance;
      if (correction.moved) {
        moves.push({
          transactionId: correction.transactionId,
          amount: collected,
          currency: current.currency,
          type,
          direction: 'debit',
        });
      }
      if (isPositiveMoney(shortfall)) {
        debtChange = await recordDebt(deps.debts, tx, {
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
        });
      }
    } else {
      balance = await balanceOf(deps, tx, reopened);
    }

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
      outcome: applied(reopened, balance),
      userId: reopened.userId,
      moves,
      debt: debtChange,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          'sportsbook.bet.reopened',
          {
            ...betEvent({ bet: reopened, providerTxId: args.providerTxId, playerId }),
            collected,
            shortfall,
          },
          step,
        ),
    };
  });
}
