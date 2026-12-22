import { and, eq, or } from 'drizzle-orm';
import {
  type DrizzleDb,
  isPositiveMoney,
  moneyMultiplyDivide,
  moneyAdd,
  moneySubtract,
  moneyCompare,
} from '@openora/core/server';
import { walletTransaction } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn } from '../turnover/deps.js';
import { lockSinceClear, minMoney, maxZero, moveProgress } from '../turnover/lock-turnover-row.js';
import type { TurnoverReversal } from '../turnover/turnover.types.js';
import { roundScope, roundSums, afterLastClear } from './round-sums.js';

export async function reverseStake(
  deps: WalletTurnoverDeps,
  tx: unknown,
  reversal: TurnoverReversal,
): Promise<void> {
  if (!turnoverOn(deps)) {
    return;
  }
  const db = tx as DrizzleDb;
  const locked = await lockSinceClear(db, reversal.userId);
  if (!locked || locked.clearedSinceStart) {
    return;
  }
  const t = walletTransaction;
  const { reversesTransactionId, externalRoundId } = reversal;
  const scope =
    externalRoundId === undefined
      ? reversesTransactionId === undefined
        ? undefined
        : and(
            eq(t.walletId, reversal.walletId),
            or(eq(t.id, reversesTransactionId), eq(t.reversedTransactionId, reversesTransactionId)),
          )
      : roundScope({ ...reversal, externalRoundId });
  if (scope === undefined) {
    return;
  }
  const sums = await roundSums(db, reversal.userId, scope);
  const share = minMoney(
    await requestedShare(db, reversal, sums),
    maxZero(moneySubtract(moneyAdd(sums.counted, sums.deferred), sums.reversed)),
  );
  if (!isPositiveMoney(share)) {
    return;
  }
  await db
    .update(t)
    .set({ turnoverContribution: share, turnoverState: 'reversal' })
    .where(eq(t.id, reversal.ledgerRowId));
  const countedNet = maxZero(moneySubtract(sums.counted, sums.reversed));
  const delta = moneySubtract(
    maxZero(moneySubtract(moneySubtract(sums.counted, sums.reversed), share)),
    countedNet,
  );
  if (moneyCompare(delta, '0') < 0) {
    await moveProgress(deps, db, reversal.userId, delta);
  }
}

async function requestedShare(
  db: DrizzleDb,
  { reversesTransactionId, amount, walletId, userId }: TurnoverReversal,
  sums: Awaited<ReturnType<typeof roundSums>>,
): Promise<string> {
  if (reversesTransactionId === undefined) {
    return isPositiveMoney(sums.staked)
      ? moneyMultiplyDivide(moneyAdd(sums.counted, sums.deferred), amount, sums.staked)
      : '0';
  }
  const t = walletTransaction;
  const [bet] = await db
    .select({
      amount: t.amount,
      contribution: t.turnoverContribution,
      state: t.turnoverState,
    })
    .from(t)
    .where(and(eq(t.id, reversesTransactionId), eq(t.walletId, walletId), afterLastClear(userId)));
  return bet?.contribution && bet.state !== 'reversal' && isPositiveMoney(bet.amount)
    ? moneyMultiplyDivide(bet.contribution, amount, bet.amount)
    : '0';
}
