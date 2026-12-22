import { and, eq, asc } from 'drizzle-orm';
import type { SportsbookPlayerSummaryInput } from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import { assertSportsbookPlayer } from '../shared/assert-sportsbook-player.js';
import { betTotals } from '../shared/bet-totals.js';
import type { BetQueryDeps } from './bet.types.js';

export async function summarizePlayerBets(
  deps: BetQueryDeps,
  { userId, ...range }: SportsbookPlayerSummaryInput,
) {
  await assertSportsbookPlayer(deps.identity, userId);
  const totals = betTotals(range);
  return deps.drizzle.db
    .select({ ...totals.columns, netResult: totals.netResult })
    .from(sportsbookBet)
    .where(and(eq(sportsbookBet.userId, userId), totals.read))
    .groupBy(sportsbookBet.currency)
    .orderBy(asc(sportsbookBet.currency));
}
