import type { WalletTransactionType } from '@openora/core/contracts';
import { type DrizzleTx, isPositiveMoney, moneyAdd, moneySubtract } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import { cancelDebtForVoid } from '../debt/cancel-debt-for-void.js';
import type { lockOutstandingDebts } from '../debt/lock-outstanding-debts.js';
import { offsetDebt } from '../debt/offset-debt.js';
import type { DebtChange } from '../shared/shared.types.js';
import { betCurrencyBalance } from './bet-currency-balance.js';
import type { LedgerDeps, SettleArgs, WalletMove } from './bet.types.js';
import { creditClosingRound } from './credit-closing-round.js';
import { emitBonusCompletions } from './emit-bonus-completions.js';
import { ledgerMismatch } from './bet.errors.js';
import { stakeToReverse } from './stake-to-reverse.js';
import { walletRef } from './wallet-ref.js';

type Settlement = {
  settled: SportsbookBetRow;
  args: SettleArgs;
  creditType: WalletTransactionType;
  debt: Awaited<ReturnType<typeof lockOutstandingDebts>> | undefined;
};

type SettlementMoney = {
  moves: WalletMove[];
  balance: string;
  debtChange: DebtChange | undefined;
};

async function reverseVoidedStake(
  deps: LedgerDeps,
  tx: DrizzleTx,
  { settled, args }: Pick<Settlement, 'settled' | 'args'>,
) {
  const { payout } = args;
  const stake = await stakeToReverse(tx, settled);
  if (!isPositiveMoney(stake.uncollected)) {
    return { credited: payout, reversesTransactionId: stake.id, debtChange: undefined };
  }
  const cancelled = await cancelDebtForVoid(deps.debts, tx, settled);
  if (!cancelled) {
    throw ledgerMismatch(
      args,
      { betId: settled.id, userId: settled.userId },
      { uncollected: stake.uncollected, missing: 'stake shortfall' },
    );
  }
  return {
    credited: moneyAdd(moneySubtract(payout, stake.uncollected), cancelled.collected),
    reversesTransactionId: isPositiveMoney(cancelled.collected) ? undefined : stake.id,
    debtChange: cancelled.change,
  };
}

export async function moveSettlementMoney(
  deps: LedgerDeps,
  tx: DrizzleTx,
  { settled, args, creditType, debt }: Settlement,
): Promise<SettlementMoney> {
  const { payout } = args;
  const reversal =
    isPositiveMoney(payout) && creditType === 'bet_reversal'
      ? await reverseVoidedStake(deps, tx, { settled, args })
      : { credited: payout, reversesTransactionId: undefined, debtChange: undefined };
  if (!isPositiveMoney(reversal.credited)) {
    return {
      ...(await closeSettledRound(deps, tx, settled, args)),
      debtChange: reversal.debtChange,
    };
  }
  const credit = await creditClosingRound(deps, tx, {
    bet: settled,
    args,
    what: 'a payout',
    amount: reversal.credited,
    type: creditType,
    reversesTransactionId: reversal.reversesTransactionId,
  });
  const offset = debt
    ? await offsetDebt(deps.debts, tx, debt, {
        provider: args.provider,
        payout,
        providerTxId: args.providerTxId,
      })
    : null;
  const debits = (offset?.moves ?? []).map((move) => ({
    ...move,
    currency: settled.currency,
    direction: 'debit' as const,
  }));
  return {
    moves: [credit.move, ...debits],
    balance: offset ? offset.newBalance : credit.balance,
    debtChange: offset ? offset.change : reversal.debtChange,
  };
}

async function closeSettledRound(
  deps: LedgerDeps,
  tx: DrizzleTx,
  settled: SportsbookBetRow,
  args: SettleArgs,
) {
  const ref = walletRef(args);
  const closed = await deps.wallet.closeRound?.(tx, {
    userId: settled.userId,
    currency: settled.currency,
    providerRef: { providerName: ref.providerName, externalRoundId: ref.externalRoundId },
  });
  await emitBonusCompletions(deps, tx, settled, closed?.completed);
  return {
    moves: [],
    balance: closed?.newBalance ?? (await betCurrencyBalance(deps, tx, settled)),
  };
}
