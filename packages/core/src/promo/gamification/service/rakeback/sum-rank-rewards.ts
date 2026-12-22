import { type SQL, sql, eq, and, gte, lte, ne, or, asc } from 'drizzle-orm';
import { sumMoney } from '@openora/core/server';
import { RAKEBACK_LIABILITY_MAX_CURRENCIES } from '../../contract/index.js';
import { promoRankPeriodicReward } from '../../schema/index.js';
import type { RakebackLiabilityDeps } from '../shared/deps.js';

const reward = promoRankPeriodicReward;

const rewardFigures = (where: SQL) => ({
  amount: sumMoney(reward.amount, where),
  rewards: sql<number>`count(*) filter (where ${where})`.mapWith(Number),
  players: sql<number>`count(distinct ${reward.userId}) filter (where ${where})`.mapWith(Number),
});

export async function sumRankRewards(
  deps: RakebackLiabilityDeps,
  from: Date,
  to: Date,
  currency: string | undefined,
) {
  const unclaimed = eq(reward.status, 'claimable');
  const created = and(gte(reward.createdAt, from), lte(reward.createdAt, to)) as SQL;
  const paid = and(
    ne(reward.status, 'claimable'),
    gte(reward.settledAt, from),
    lte(reward.settledAt, to),
  ) as SQL;
  const rows = await deps.drizzle.db
    .select({
      currency: reward.currency,
      unclaimed: rewardFigures(unclaimed).amount,
      unclaimedRewards: rewardFigures(unclaimed).rewards,
      unclaimedPlayers: rewardFigures(unclaimed).players,
      created: rewardFigures(created).amount,
      createdRewards: rewardFigures(created).rewards,
      createdPlayers: rewardFigures(created).players,
      paid: rewardFigures(paid).amount,
      paidRewards: rewardFigures(paid).rewards,
      paidPlayers: rewardFigures(paid).players,
    })
    .from(reward)
    .where(
      and(
        or(unclaimed, created, paid),
        currency ? eq(reward.currency, currency.toUpperCase()) : undefined,
      ),
    )
    .groupBy(reward.currency)
    .orderBy(asc(reward.currency))
    .limit(RAKEBACK_LIABILITY_MAX_CURRENCIES + 1);
  return {
    currencies: rows.slice(0, RAKEBACK_LIABILITY_MAX_CURRENCIES).map((row) => ({
      currency: row.currency,
      unclaimed: {
        amount: row.unclaimed,
        rewards: row.unclaimedRewards,
        players: row.unclaimedPlayers,
      },
      created: { amount: row.created, rewards: row.createdRewards, players: row.createdPlayers },
      paid: { amount: row.paid, rewards: row.paidRewards, players: row.paidPlayers },
    })),
    truncated: rows.length > RAKEBACK_LIABILITY_MAX_CURRENCIES,
  };
}
