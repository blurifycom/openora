import { eq, and, sql } from 'drizzle-orm';
import { type DrizzleTx, MONEY_ZERO, moneyAdd, moneyMultiplyDivide } from '@openora/core/server';
import { type PromoGrant, promoGrant, promoGrantRound } from '../../schema/index.js';
import type { FundSplit } from '../shared/fund-bucket.js';
import type { RoundKey } from '../shared/bonus-locks.js';
import { type Outstanding, roundWhere } from './read-round-stakes.js';
import { isPositive } from './split-across-grants.js';

export async function readGrantStatus(tx: DrizzleTx, grantId: PromoGrant['id']) {
  const [row] = await tx
    .select({ status: promoGrant.status })
    .from(promoGrant)
    .where(eq(promoGrant.id, grantId));
  return row?.status ?? null;
}

export async function readGrantBalance(tx: DrizzleTx, grantId: PromoGrant['id']) {
  const [row] = await tx
    .select({ bonusBalance: promoGrant.bonusBalance })
    .from(promoGrant)
    .where(eq(promoGrant.id, grantId));
  return row?.bonusBalance ?? MONEY_ZERO;
}

export async function creditGrantBonus(tx: DrizzleTx, grantId: PromoGrant['id'], slice: FundSplit) {
  const [row] = await tx
    .update(promoGrant)
    .set(returnTo(slice))
    .where(and(eq(promoGrant.id, grantId), eq(promoGrant.status, 'active')))
    .returning({ balanceAfter: promoGrant.bonusBalance });
  return row ? { balanceAfter: row.balanceAfter, progressReversed: MONEY_ZERO } : null;
}

export async function reverseGrantRound(
  tx: DrizzleTx,
  args: RoundKey,
  { outstanding, slice }: { outstanding: Outstanding; slice: FundSplit },
) {
  const { stake } = outstanding;
  const total = moneyAdd(outstanding.bonus, outstanding.realTotal);
  const returned = moneyAdd(
    moneyAdd(slice.bonus, slice.free),
    moneyAdd(slice.unlinked, slice.linked),
  );
  const shareOf = (amount: string) =>
    isPositive(total) && isPositive(amount)
      ? moneyMultiplyDivide(amount, returned, total)
      : MONEY_ZERO;
  const progressReversed = shareOf(stake.credited);
  const [row] = await tx
    .update(promoGrant)
    .set({
      ...returnTo(slice),
      wageringProgress: sql`GREATEST(0, ${promoGrant.wageringProgress} - ${progressReversed}::numeric)`,
    })
    .where(and(eq(promoGrant.id, stake.grantId), eq(promoGrant.status, 'active')))
    .returning({ balanceAfter: promoGrant.bonusBalance });
  if (!row) {
    return null;
  }
  const [round] = await tx
    .select({ id: promoGrantRound.id, progressPending: promoGrantRound.progressPending })
    .from(promoGrantRound)
    .where(and(roundWhere(args), eq(promoGrantRound.grantId, stake.grantId)))
    .for('update');
  const pendingReversed = round ? shareOf(round.progressPending) : MONEY_ZERO;
  if (round && isPositive(pendingReversed)) {
    await tx
      .update(promoGrantRound)
      .set({
        progressPending: sql`GREATEST(0, ${promoGrantRound.progressPending} - ${pendingReversed}::numeric)`,
      })
      .where(eq(promoGrantRound.id, round.id));
  }
  return { balanceAfter: row.balanceAfter, progressReversed };
}

function returnTo(slice: FundSplit) {
  return {
    bonusBalance: sql`${promoGrant.bonusBalance} + ${slice.bonus}::numeric`,
    unlinkedCash: sql`${promoGrant.unlinkedCash} + ${slice.unlinked}::numeric`,
    linkedCash: sql`${promoGrant.linkedCash} + ${slice.linked}::numeric`,
  };
}
