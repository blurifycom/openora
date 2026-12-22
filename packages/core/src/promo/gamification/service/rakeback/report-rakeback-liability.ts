import { type SQL, sql, eq, and, gte, lte, or, asc } from 'drizzle-orm';
import { dayRangeInstants } from '@openora/core/contracts';
import { sumMoney } from '@openora/core/server';
import {
  type RakebackLiabilityInput,
  type RakebackLiabilityReport,
  resolveRakebackLiabilityRange,
  RAKEBACK_LIABILITY_MAX_CURRENCIES,
} from '../../contract/index.js';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { RakebackLiabilityDeps } from '../shared/deps.js';
import { sumRankRewards } from './sum-rank-rewards.js';

const accrual = promoRakebackAccrual;

const figures = (where: SQL) => ({
  amount: sumMoney(accrual.amount, where),
  accruals: sql<number>`count(*) filter (where ${where})`.mapWith(Number),
  players: sql<number>`count(distinct ${accrual.userId}) filter (where ${where})`.mapWith(Number),
});

export async function reportRakebackLiability(
  deps: RakebackLiabilityDeps,
  { currency, ...dates }: RakebackLiabilityInput,
  now = new Date(),
): Promise<RakebackLiabilityReport> {
  const range = resolveRakebackLiabilityRange(dates, now);
  const { from, to } = dayRangeInstants(range);
  const unclaimed = eq(accrual.status, 'accrued');
  const accrued = and(gte(accrual.createdAt, from), lte(accrual.createdAt, to)) as SQL;
  const claimed = and(
    eq(accrual.status, 'claimed'),
    gte(accrual.settledAt, from),
    lte(accrual.settledAt, to),
  ) as SQL;
  const rows = await deps.drizzle.db
    .select({
      currency: accrual.currency,
      unclaimedAmount: figures(unclaimed).amount,
      unclaimedAccruals: figures(unclaimed).accruals,
      unclaimedPlayers: figures(unclaimed).players,
      accruedAmount: figures(accrued).amount,
      accruedAccruals: figures(accrued).accruals,
      accruedPlayers: figures(accrued).players,
      claimedAmount: figures(claimed).amount,
      claimedAccruals: figures(claimed).accruals,
      claimedPlayers: figures(claimed).players,
    })
    .from(accrual)
    .where(
      and(
        or(unclaimed, accrued, claimed),
        currency ? eq(accrual.currency, currency.toUpperCase()) : undefined,
      ),
    )
    .groupBy(accrual.currency)
    .orderBy(asc(accrual.currency))
    .limit(RAKEBACK_LIABILITY_MAX_CURRENCIES + 1);
  return {
    ...range,
    currencies: rows.slice(0, RAKEBACK_LIABILITY_MAX_CURRENCIES).map((row) => ({
      currency: row.currency,
      unclaimed: {
        amount: row.unclaimedAmount,
        accruals: row.unclaimedAccruals,
        players: row.unclaimedPlayers,
      },
      accrued: {
        amount: row.accruedAmount,
        accruals: row.accruedAccruals,
        players: row.accruedPlayers,
      },
      claimed: {
        amount: row.claimedAmount,
        accruals: row.claimedAccruals,
        players: row.claimedPlayers,
      },
    })),
    truncated: rows.length > RAKEBACK_LIABILITY_MAX_CURRENCIES,
    rankRewards: await sumRankRewards(deps, from, to, currency),
  };
}
