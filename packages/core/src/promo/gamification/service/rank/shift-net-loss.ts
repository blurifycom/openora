import { sql } from 'drizzle-orm';
import { type DrizzleTx, moneyCompare, MONEY_ZERO } from '@openora/core/server';
import { type PromoPlayerRank, promoRankPeriodWager } from '../../schema/index.js';
import type { NetLossPeriod } from './rank.types.js';

export async function shiftNetLoss(
  tx: DrizzleTx,
  shift: {
    userId: PromoPlayerRank['userId'];
    currency: string;
    delta: string;
    periods: readonly NetLossPeriod[];
  },
): Promise<void> {
  if (moneyCompare(shift.delta, MONEY_ZERO) === 0 || shift.periods.length === 0) {
    return;
  }
  await tx
    .insert(promoRankPeriodWager)
    .values(
      shift.periods.map(({ kind, periodKey }) => ({
        userId: shift.userId,
        kind,
        periodKey,
        currency: shift.currency,
        netLoss: shift.delta,
        staked: false,
      })),
    )
    .onConflictDoUpdate({
      target: [
        promoRankPeriodWager.userId,
        promoRankPeriodWager.kind,
        promoRankPeriodWager.periodKey,
      ],
      set: {
        netLoss: sql`${promoRankPeriodWager.netLoss} + ${shift.delta}::numeric`,
        updatedAt: sql`now()`,
      },
    });
}
