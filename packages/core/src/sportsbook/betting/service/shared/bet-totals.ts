import { inArray, type SQL, sql, isNotNull, eq, or } from 'drizzle-orm';
import type { DateRange } from '@openora/core/contracts';
import { sumMoney } from '@openora/core/server';
import { sportsbookBet } from '../../schema/index.js';
import { within } from './within.js';

export const openBet = inArray(sportsbookBet.status, ['reserved', 'accepted']);

export function betTotals(range: DateRange) {
  const bet = sportsbookBet;
  const allOf = (conditions: SQL[]) => sql`(${sql.join(conditions, sql` and `)})`;
  const accepted = allOf([isNotNull(bet.acceptedAt), ...within(bet.acceptedAt, range)]);
  const reserved = allOf([eq(bet.status, 'reserved'), ...within(bet.createdAt, range)]);
  const staked = sql`(${accepted} or ${reserved})`;
  const settled = allOf([eq(bet.status, 'settled'), ...within(bet.settledAt, range)]);
  return {
    columns: {
      currency: bet.currency,
      bets: sql<number>`count(*) filter (where ${staked})`.mapWith(Number),
      stake: sumMoney(bet.stake, staked),
      cashStake: sumMoney(bet.cashStake, staked),
      promotionStake: sumMoney(sql`${bet.stake} - ${bet.cashStake}`, staked),
      payout: sumMoney(bet.payoutTotal, settled),
      cashPayout: sumMoney(sql`${bet.payoutTotal} - ${bet.promotionPaid}`, settled),
      promotionPayout: sumMoney(bet.promotionPaid, settled),
      openExposure: sumMoney(bet.stake, openBet),
    },
    netResult: sql<string>`(${sumMoney(bet.cashStake, staked)} - ${sumMoney(bet.payoutTotal, settled)})::numeric(38, 18)`,
    read: or(staked, settled, openBet),
  };
}
