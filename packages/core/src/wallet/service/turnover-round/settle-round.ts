import { and, eq, sql } from 'drizzle-orm';
import { type DrizzleDb, moneyAdd, isPositiveMoney, moneySubtract } from '@openora/core/server';
import { walletTransaction } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn } from '../turnover/deps.js';
import { lockTurnoverRow, maxZero, moveProgress } from '../turnover/lock-turnover-row.js';
import type { TurnoverRound } from '../turnover/turnover.types.js';
import { roundScope, afterLastClear, roundSums } from './round-sums.js';

export async function settleRound(
  deps: WalletTurnoverDeps,
  tx: unknown,
  round: TurnoverRound,
): Promise<void> {
  if (!turnoverOn(deps)) {
    return;
  }
  const db = tx as DrizzleDb;
  if (!(await lockTurnoverRow(db, round.userId))) {
    return;
  }
  const t = walletTransaction;
  const flipped = await db
    .update(t)
    .set({ turnoverState: 'counted' })
    .where(
      and(
        roundScope(round),
        eq(t.type, 'bet'),
        eq(t.direction, 'debit'),
        eq(t.turnoverState, 'deferred'),
      ),
    )
    .returning({
      contribution: t.turnoverContribution,
      afterClear: sql<boolean>`${afterLastClear(round.userId)}`,
    });
  const settled = flipped
    .filter(({ afterClear }) => afterClear)
    .reduce((sum, row) => moneyAdd(sum, row.contribution ?? '0'), '0');
  if (!isPositiveMoney(settled)) {
    return;
  }
  const { counted, reversed } = await roundSums(db, round.userId, roundScope(round));
  const delta = moneySubtract(
    maxZero(moneySubtract(counted, reversed)),
    maxZero(moneySubtract(moneySubtract(counted, settled), reversed)),
  );
  if (isPositiveMoney(delta)) {
    await moveProgress(deps, db, round.userId, delta);
  }
}
