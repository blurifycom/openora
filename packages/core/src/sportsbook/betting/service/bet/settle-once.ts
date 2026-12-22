import { and, eq } from 'drizzle-orm';
import type { WalletTransactionType, BonusCompletion } from '@openora/core/contracts';
import { moneyCompare, isPositiveMoney, moneyAdd, moneySubtract } from '@openora/core/server';
import { sportsbookBet, sportsbookBetTransaction } from '../../schema/index.js';
import { lockOutstandingDebts } from '../debt/lock-outstanding-debts.js';
import { type DebtChange } from '../shared/shared.types.js';
import { cancelDebtForVoid } from '../debt/cancel-debt-for-void.js';
import { offsetDebt } from '../debt/offset-debt.js';
import { writeDebtAudit } from '../debt/write-debt-audit.js';
import { fileFinding } from '../shared/file-finding.js';
import { locks } from '../shared/locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { applied } from './applied.js';
import { balanceOf } from './balance-of.js';
import { betEvent } from './bet-event.js';
import { LedgerRefusal, LedgerRaceLost } from './bet.errors.js';
import type { LedgerDeps, SettleArgs, StepHook, LedgerResult, WalletMove } from './bet.types.js';
import { defaultPromotionAmount } from './default-promotion-amount.js';
import { findBet } from './find-bet.js';
import { findStored } from './find-stored.js';
import { hasOrigin } from './has-origin.js';
import { invalidAmount } from './invalid-amount.js';
import { isUnusualPromotionPayout } from './is-unusual-promotion-payout.js';
import { isValidPromotionAmount } from './is-valid-promotion-amount.js';
import { isValidSettlement } from './is-valid-settlement.js';
import { ledgerMismatch } from './ledger-mismatch.js';
import { openVersion } from './open-version.js';
import { raceLostOnReplayMismatch } from './race-lost-on-replay-mismatch.js';
import { requestFingerprint } from './request-fingerprint.js';
import { reverseSettledStake } from './reverse-settled-stake.js';
import { runLedgerTransaction } from './run-ledger-transaction.js';
import { stakeToReverse } from './stake-to-reverse.js';
import { trackSettledStake } from './track-settled-stake.js';
import { transitionRefused } from './transition-refused.js';
import { walletRef } from './wallet-ref.js';

export async function settleOnce(
  deps: LedgerDeps,
  args: SettleArgs,
  step?: StepHook,
): Promise<LedgerResult> {
  const db = deps.drizzle.db;
  const bet = await findBet(db, args);
  const fingerprint = requestFingerprint({
    kind: 'settle',
    provider: args.provider,
    providerBetId: args.providerBetId,
    userId: bet?.userId ?? null,
    amount: args.payout,
    result: args.result,
    version: args.expectedVersion,
    promotionAmount: args.promotionAmount,
  });
  const stored = await findStored(db, args);
  if (stored) {
    return answerStored(stored, fingerprint, 'settle');
  }
  if (!bet) {
    throw (await hasOrigin(db, args))
      ? transitionRefused(args, 'settle', undefined)
      : new LedgerRefusal('bet_not_found');
  }

  return runLedgerTransaction(deps, db, async (tx) => {
    await locks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'settle');
    }
    const current = await openVersion(tx, { bet, status: 'accepted', args, kind: 'settle' });
    const { payout, result } = args;
    const promotionAmount = args.promotionAmount ?? defaultPromotionAmount(current, result, payout);
    if (
      !isValidSettlement(current, result, payout) ||
      !isValidPromotionAmount(current, result, payout, promotionAmount)
    ) {
      throw invalidAmount(
        args,
        { result, payout, promotionAmount, decimals: current.currencyDecimals },
        { betId: current.id, userId: current.userId },
      );
    }
    if (moneyCompare(payout, current.potentialPayout) > 0) {
      await fileFinding(tx, {
        kind: 'payout_above_potential',
        dedupeKey: `payout_above_potential:${args.provider}:${args.providerTxId}`,
        provider: args.provider,
        betId: current.id,
        userId: current.userId,
        detail: {
          providerTxId: args.providerTxId,
          payout,
          potentialPayout: current.potentialPayout,
        },
      });
    }
    if (isUnusualPromotionPayout(current, payout)) {
      await fileFinding(tx, {
        kind: 'promotion_payout_unusual',
        dedupeKey: `promotion_payout_unusual:${args.provider}:${args.providerTxId}`,
        provider: args.provider,
        betId: current.id,
        userId: current.userId,
        detail: {
          providerTxId: args.providerTxId,
          payout,
          stake: current.stake,
          odds: current.legs.map((leg) => leg.odds ?? null),
        },
      });
    }
    const pays = isPositiveMoney(payout);
    const creditType: WalletTransactionType =
      result === 'void' && isPositiveMoney(current.cashStake) ? 'bet_reversal' : 'win';
    const debt = pays && creditType === 'win' ? await lockOutstandingDebts(tx, current) : undefined;

    const [settled] = await tx
      .update(sportsbookBet)
      .set({
        status: 'settled',
        result,
        payoutTotal: payout,
        promotionPaid: promotionAmount,
        settledAt: new Date(),
      })
      .where(
        and(
          eq(sportsbookBet.id, current.id),
          eq(sportsbookBet.status, 'accepted'),
          eq(sportsbookBet.version, current.version),
        ),
      )
      .returning();
    if (!settled) {
      throw transitionRefused(args, 'settle', current);
    }

    const moves: WalletMove[] = [];
    let balance: string;
    let debtChange: DebtChange | undefined;
    let credited = payout;
    let reversesTransactionId: string | undefined;
    if (pays && creditType === 'bet_reversal') {
      const stake = await stakeToReverse(tx, settled);
      reversesTransactionId = stake.id;
      if (isPositiveMoney(stake.uncollected)) {
        const cancelled = await cancelDebtForVoid(deps.debts, tx, settled);
        if (!cancelled) {
          throw ledgerMismatch(
            args,
            { betId: settled.id, userId: settled.userId },
            { uncollected: stake.uncollected, missing: 'stake shortfall' },
          );
        }
        debtChange = cancelled.change;
        credited = moneyAdd(moneySubtract(payout, stake.uncollected), cancelled.collected);
        if (isPositiveMoney(cancelled.collected)) {
          reversesTransactionId = undefined;
        }
      }
    }
    let completed: readonly BonusCompletion[] = [];
    if (isPositiveMoney(credited)) {
      const raceLost = (heldBy: string | undefined) =>
        new LedgerRaceLost('a payout', args, { betId: settled.id, userId: settled.userId }, heldBy);
      const credit = await raceLostOnReplayMismatch(
        raceLost,
        deps.wallet.credit(tx, {
          userId: settled.userId,
          amount: credited,
          currency: settled.currency,
          type: creditType,
          allowNewCurrency: true,
          closesRound: true,
          providerRef: walletRef(args),
          reversesTransactionId,
        }),
      );
      if (!credit.ok) {
        throw ledgerMismatch(
          args,
          { betId: settled.id, userId: settled.userId },
          { move: 'a payout', walletRefusal: credit.reason },
        );
      }
      if (!credit.moved) {
        throw raceLost(credit.replayedTransactionId);
      }
      completed = credit.completed ?? [];
      moves.push({
        transactionId: credit.transactionId,
        amount: credited,
        currency: settled.currency,
        type: creditType,
        direction: 'credit',
      });
      balance = credit.newBalance;
      const offset = debt
        ? await offsetDebt(deps.debts, tx, debt, {
            provider: args.provider,
            payout,
            providerTxId: args.providerTxId,
          })
        : null;
      if (offset) {
        moves.push(
          ...offset.moves.map((move) => ({
            ...move,
            currency: settled.currency,
            direction: 'debit' as const,
          })),
        );
        balance = offset.newBalance;
        debtChange = offset.change;
      }
    } else {
      const ref = walletRef(args);
      const closed = await deps.wallet.closeRound?.(tx, {
        userId: settled.userId,
        currency: settled.currency,
        providerRef: { providerName: ref.providerName, externalRoundId: ref.externalRoundId },
      });
      completed = closed?.completed ?? [];
      balance = closed?.newBalance ?? (await balanceOf(deps, tx, settled));
    }
    for (const { grantId, convertedAmount } of completed) {
      await deps.events.emitInTransaction(tx, 'promo.bonus.completed', {
        userId: settled.userId,
        grantId,
        currency: settled.currency,
        convertedAmount,
      });
    }
    if (result === 'void') {
      await reverseSettledStake(deps, tx, settled, args);
    } else {
      const credits = await trackSettledStake(deps, tx, settled, args);
      if (credits.length > 0) {
        moves.push(
          ...credits.map(
            (credit): WalletMove => ({ ...credit, type: 'cashback', direction: 'credit' }),
          ),
        );
        balance = await balanceOf(deps, tx, settled);
      }
    }

    await tx.insert(sportsbookBetTransaction).values({
      provider: args.provider,
      providerTxId: args.providerTxId,
      providerBetId: args.providerBetId,
      betId: settled.id,
      userId: settled.userId,
      kind: 'settle',
      amount: payout,
      promotionAmount,
      betVersion: settled.version,
      fingerprint,
      result,
      walletTransactionIds: moves.map((m) => m.transactionId),
      balanceAfter: balance,
      currency: settled.currency,
    });
    if (debtChange) {
      await writeDebtAudit(deps.debts, tx, debtChange);
    }
    await step?.(tx, settled);
    return {
      outcome: applied(settled, balance),
      userId: settled.userId,
      moves,
      debt: debtChange,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          'sportsbook.bet.settled',
          {
            ...betEvent({ bet: settled, providerTxId: args.providerTxId, playerId }),
            result,
            payout,
            promotionAmount,
          },
          step,
        ),
    };
  });
}
