import { and, eq } from 'drizzle-orm';
import type { WalletTransactionType } from '@openora/core/contracts';
import { moneyCompare, isPositiveMoney, type DrizzleTx } from '@openora/core/server';
import {
  type SportsbookBetRow,
  sportsbookBet,
  sportsbookBetTransaction,
} from '../../schema/index.js';
import { lockOutstandingDebts } from '../debt/lock-outstanding-debts.js';
import { writeDebtAudit } from '../debt/write-debt-audit.js';
import { fileFinding } from '../shared/file-finding.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
import { announceBet } from './announce-bet.js';
import { answerStored } from './answer-stored.js';
import { appliedOutcome, betEvent } from './bet.mappers.js';
import { betCurrencyBalance } from './bet-currency-balance.js';
import type { LedgerDeps, SettleArgs, StepHook, LedgerResult, WalletMove } from './bet.types.js';
import {
  defaultPromotionAmount,
  isValidPromotionAmount,
  isValidSettlement,
} from './is-valid-settlement.js';
import { findBet, findStored } from './find-bet.js';
import { invalidAmount, transitionRefused } from './bet.errors.js';
import { isUnusualPromotionPayout } from './times-decimal.js';
import { openVersion } from './open-version.js';
import { requestFingerprint } from './request-fingerprint.js';
import { runLedgerTransaction } from './run-ledger-op.js';
import { explainMissingBet } from './explain-missing-bet.js';
import { moveSettlementMoney } from './move-settlement-money.js';
import { reverseSettledStake } from './reverse-settled-stake.js';
import { trackSettledStake } from './track-settled-stake.js';

function checkSettlement(current: SportsbookBetRow, args: SettleArgs) {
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
  return promotionAmount;
}

async function fileSettlementFindings(tx: DrizzleTx, current: SportsbookBetRow, args: SettleArgs) {
  const { payout } = args;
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
}

async function lockPayoutDebts(
  tx: DrizzleTx,
  current: SportsbookBetRow,
  { payout, result }: SettleArgs,
) {
  const creditType: WalletTransactionType =
    result === 'void' && isPositiveMoney(current.cashStake) ? 'bet_reversal' : 'win';
  const debt =
    isPositiveMoney(payout) && creditType === 'win'
      ? await lockOutstandingDebts(tx, current)
      : undefined;
  return { creditType, debt };
}

async function markSettled(
  tx: DrizzleTx,
  current: SportsbookBetRow,
  args: SettleArgs,
  promotionAmount: string,
) {
  const [settled] = await tx
    .update(sportsbookBet)
    .set({
      status: 'settled',
      result: args.result,
      payoutTotal: args.payout,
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
  return settled;
}

async function applySettledStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  settled: SportsbookBetRow,
  args: SettleArgs,
): Promise<WalletMove[]> {
  if (args.result === 'void') {
    await reverseSettledStake(deps, tx, settled, args);
    return [];
  }
  const credits = await trackSettledStake(deps, tx, settled, args);
  return credits.map(
    (credit): WalletMove => ({ ...credit, type: 'cashback', direction: 'credit' }),
  );
}

async function recordSettlement(
  tx: DrizzleTx,
  {
    args,
    settled,
    promotionAmount,
    fingerprint,
    moves,
    balance,
  }: {
    args: SettleArgs;
    promotionAmount: string;
    settled: SportsbookBetRow;
    fingerprint: string;
    moves: WalletMove[];
    balance: string;
  },
) {
  await tx.insert(sportsbookBetTransaction).values({
    provider: args.provider,
    providerTxId: args.providerTxId,
    providerBetId: args.providerBetId,
    betId: settled.id,
    userId: settled.userId,
    kind: 'settle',
    amount: args.payout,
    promotionAmount,
    betVersion: settled.version,
    fingerprint,
    result: args.result,
    walletTransactionIds: moves.map((m) => m.transactionId),
    balanceAfter: balance,
    currency: settled.currency,
  });
}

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
    throw await explainMissingBet(db, args, 'settle');
  }

  return runLedgerTransaction(deps, db, async (tx) => {
    await sportsbookLocks.lockPlayer(tx, bet.userId);
    const again = await findStored(tx, args);
    if (again) {
      return answerStored(again, fingerprint, 'settle');
    }
    const current = await openVersion(tx, { bet, status: 'accepted', args, kind: 'settle' });
    const { payout, result } = args;
    const promotionAmount = checkSettlement(current, args);
    await fileSettlementFindings(tx, current, args);
    const { creditType, debt } = await lockPayoutDebts(tx, current, args);
    const settled = await markSettled(tx, current, args, promotionAmount);
    const money = await moveSettlementMoney(deps, tx, { settled, args, creditType, debt });
    const cashback = await applySettledStake(deps, tx, settled, args);
    const moves = [...money.moves, ...cashback];
    const balance =
      cashback.length > 0 ? await betCurrencyBalance(deps, tx, settled) : money.balance;
    const { debtChange } = money;
    await recordSettlement(tx, {
      args,
      settled,
      promotionAmount,
      fingerprint,
      moves,
      balance,
    });
    if (debtChange) {
      await writeDebtAudit(deps.debts, tx, debtChange);
    }
    await step?.(tx, settled);
    return {
      outcome: appliedOutcome(settled, balance),
      userId: settled.userId,
      moves,
      debt: debtChange,
      announce: (playerId) =>
        announceBet(
          deps,
          tx,
          {
            topic: 'sportsbook.bet.settled',
            payload: {
              ...betEvent({ bet: settled, providerTxId: args.providerTxId, playerId }),
              result,
              payout,
              promotionAmount,
            },
          },
          step,
        ),
    };
  });
}
