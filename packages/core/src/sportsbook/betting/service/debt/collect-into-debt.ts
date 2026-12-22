import { sql, and, eq, gte } from 'drizzle-orm';
import {
  type DrizzleTx,
  type AdminCaller,
  moneyCompare,
  moneyAdd,
  findOneOrThrow,
} from '@openora/core/server';
import { type SportsbookPlayerDebtRow, sportsbookPlayerDebt } from '../../schema/index.js';
import type { DebtMove } from '../shared/shared.types.js';
import { SportsbookDebtNotFoundError } from './debt.errors.js';
import type { DebtDeps, CollectionSlice, DebtCollection } from './debt.types.js';
import { releaseHoldIfClear } from './release-hold-if-clear.js';

export async function collectIntoDebt(
  deps: DebtDeps,
  tx: DrizzleTx,
  before: SportsbookPlayerDebtRow,
  {
    slices,
    cause,
    actor,
  }: {
    slices: CollectionSlice[];
    cause: 'offset' | 'collected';
    actor: AdminCaller | null;
  },
): Promise<DebtCollection | null> {
  const moves: DebtMove[] = [];
  let collected = '0';
  let newBalance = '0';
  for (const { amount, type, providerRef } of slices) {
    const correction = await deps.wallet.correctionDebit(tx, {
      userId: before.userId,
      amount,
      currency: before.currency,
      type,
      providerRef,
    });
    newBalance = correction.newBalance;
    if (!correction.moved) {
      if (moneyCompare(correction.collected, '0') > 0) {
        throw new Error(
          'sportsbook debt: the wallet replayed a collection the debt never recorded',
        );
      }
      break;
    }
    moves.push({ transactionId: correction.transactionId, amount: correction.collected, type });
    collected = moneyAdd(collected, correction.collected);
    if (moneyCompare(correction.shortfall, '0') > 0) {
      break;
    }
  }
  if (moves.length === 0) {
    return null;
  }
  const rows = await tx
    .update(sportsbookPlayerDebt)
    .set({
      collected: sql`${sportsbookPlayerDebt.collected} + ${collected}`,
      outstanding: sql`${sportsbookPlayerDebt.outstanding} - ${collected}`,
      status: sql`case when ${sportsbookPlayerDebt.outstanding} - ${collected} = 0 then 'cleared' else 'open' end::sportsbook_debt_status`,
    })
    .where(
      and(eq(sportsbookPlayerDebt.id, before.id), gte(sportsbookPlayerDebt.outstanding, collected)),
    )
    .returning();
  const debt = findOneOrThrow(rows, new SportsbookDebtNotFoundError(before.id));
  const holdActive = await releaseHoldIfClear(deps, tx, debt.userId);
  return {
    change: {
      before,
      debt,
      cause,
      amount: collected,
      holdActive,
      actor,
    },
    moves,
    collected,
    newBalance,
  };
}
