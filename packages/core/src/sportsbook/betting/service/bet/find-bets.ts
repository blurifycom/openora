import { type SQL, sql, and, gte, lte, inArray, eq, count } from 'drizzle-orm';
import { dayRangeInstants, userIdOfPlayer, withPlayerIds } from '@openora/core/contracts';
import {
  type BetsFindSortBy,
  type BetsFindInput,
  type BetsFind,
  resolveBetsFindRange,
} from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import type { BetsFindDeps } from './bet.types.js';

const bet = sportsbookBet;

const SORT_COLUMNS: Record<BetsFindSortBy, SQL> = {
  placedAt: sql`${bet.createdAt}`,
  stake: sql`${bet.stake}`,
  potentialPayout: sql`${bet.potentialPayout}`,
};

export async function findBets(
  deps: BetsFindDeps,
  { status, result, playerId, currency, minStake, sortBy, sortDir, limit, ...days }: BetsFindInput,
  now = new Date(),
): Promise<BetsFind> {
  const range = resolveBetsFindRange(days, now);
  const { from, to } = dayRangeInstants(range);
  const db = deps.drizzle.db;
  const playerUserId = playerId ? await userIdOfPlayer(deps.identity, playerId) : null;
  const where = and(
    gte(bet.createdAt, from),
    lte(bet.createdAt, to),
    status?.length ? inArray(bet.status, status) : undefined,
    result?.length ? inArray(bet.result, result) : undefined,
    playerId ? (playerUserId === null ? sql`false` : eq(bet.userId, playerUserId)) : undefined,
    currency ? eq(bet.currency, currency.toUpperCase()) : undefined,
    minStake ? gte(bet.stake, minStake) : undefined,
  );
  const direction = sql.raw(sortDir);
  const [rows, totals] = await Promise.all([
    db
      .select({
        betId: bet.id,
        userId: bet.userId,
        status: bet.status,
        result: bet.result,
        currency: bet.currency,
        stake: bet.stake,
        potentialPayout: bet.potentialPayout,
        payoutTotal: bet.payoutTotal,
        legs: sql<number>`jsonb_array_length(${bet.legs})`.mapWith(Number),
        placedAt: bet.createdAt,
        settledAt: bet.settledAt,
      })
      .from(bet)
      .where(where)
      .orderBy(sql`${SORT_COLUMNS[sortBy]} ${direction}`, sql`${bet.id} ${direction}`)
      .limit(limit + 1),
    db.select({ total: count() }).from(bet).where(where),
  ]);
  return {
    placedFrom: range.dateFrom,
    placedTo: range.dateTo,
    total: totals[0]?.total ?? 0,
    truncated: rows.length > limit,
    bets: (await withPlayerIds(deps.identity, rows.slice(0, limit))).map((row) => ({
      ...row,
      placedAt: row.placedAt.toISOString(),
      settledAt: row.settledAt?.toISOString() ?? null,
    })),
  };
}
