import { sql, and, eq, inArray, asc } from 'drizzle-orm';
import type { BonusWagerArgs } from '@openora/core/contracts';
import { type DrizzleTx, moneyAdd, moneySubtract, MONEY_ZERO } from '@openora/core/server';
import { type PromoGrant, promoGrantEntry, promoGrantRound } from '../../schema/index.js';
import type { RoundKey } from '../shared/bonus-locks.js';
import { isPositive } from './split-across-grants.js';

type RoundStake = {
  grantId: PromoGrant['id'];
  bonusStake: string;
  realStake: string;
  unlinkedStake: string;
  linkedStake: string;
  credited: string;
  bonusReturned: string;
  realReturned: string;
  unlinkedReturned: string;
  linkedReturned: string;
};

export async function sumOutstandingRoundStake(
  tx: DrizzleTx,
  args: BonusWagerArgs,
): Promise<string> {
  const rows = await readRoundStakes(tx, args);
  return rows.reduce(
    (sum, row) =>
      moneyAdd(
        sum,
        moneySubtract(
          moneyAdd(row.bonusStake, row.realStake),
          moneyAdd(row.bonusReturned, row.realReturned),
        ),
      ),
    MONEY_ZERO,
  );
}

export async function readRoundStakes(tx: DrizzleTx, round: RoundKey): Promise<RoundStake[]> {
  const onStake = sql`${promoGrantEntry.type} = 'stake'`;
  const onReversal = sql`${promoGrantEntry.type} = 'reversal'`;
  const always = sql`true`;
  const total = (
    when: typeof onStake,
    column: (typeof promoGrantEntry)[
      | 'realAmount'
      | 'unlinkedAmount'
      | 'linkedAmount'
      | 'wageringDelta'
      | 'bonusAmount'],
  ) => sql<string>`sum(case when ${when} then ${column} else 0 end)::text`;
  return tx
    .select({
      grantId: promoGrantEntry.grantId,
      bonusStake: sql<string>`(-sum(case when ${onStake} then ${promoGrantEntry.bonusAmount} else 0 end))::text`,
      realStake: total(onStake, promoGrantEntry.realAmount),
      unlinkedStake: total(onStake, promoGrantEntry.unlinkedAmount),
      linkedStake: total(onStake, promoGrantEntry.linkedAmount),
      credited: total(always, promoGrantEntry.wageringDelta),
      bonusReturned: total(onReversal, promoGrantEntry.bonusAmount),
      realReturned: total(onReversal, promoGrantEntry.realAmount),
      unlinkedReturned: total(onReversal, promoGrantEntry.unlinkedAmount),
      linkedReturned: total(onReversal, promoGrantEntry.linkedAmount),
    })
    .from(promoGrantEntry)
    .where(
      and(
        eq(promoGrantEntry.userId, round.userId),
        eq(promoGrantEntry.currency, round.currency),
        eq(promoGrantEntry.providerName, round.providerName),
        eq(promoGrantEntry.externalRoundId, round.externalRoundId),
        inArray(promoGrantEntry.type, ['stake', 'reversal', 'progress']),
      ),
    )
    .groupBy(promoGrantEntry.grantId)
    .orderBy(asc(promoGrantEntry.grantId));
}

export function roundWhere(args: RoundKey) {
  return and(
    eq(promoGrantRound.userId, args.userId),
    eq(promoGrantRound.currency, args.currency),
    eq(promoGrantRound.providerName, args.providerName),
    eq(promoGrantRound.externalRoundId, args.externalRoundId),
  );
}

export type Outstanding = ReturnType<typeof outstandingOf>;

export function outstandingOf(stake: RoundStake) {
  const unlinked = moneySubtract(stake.unlinkedStake, stake.unlinkedReturned);
  const linked = moneySubtract(stake.linkedStake, stake.linkedReturned);
  const realTotal = moneySubtract(stake.realStake, stake.realReturned);
  const free = moneySubtract(realTotal, moneyAdd(unlinked, linked));
  return {
    stake,
    bonus: moneySubtract(stake.bonusStake, stake.bonusReturned),
    unlinked,
    linked,
    free: isPositive(free) ? free : MONEY_ZERO,
    realTotal,
  };
}
