import { eq, asc } from 'drizzle-orm';
import type { SportsbookBet } from '../../contract/index.js';
import { sportsbookBet, sportsbookBetTransaction } from '../../schema/index.js';
import { SportsbookBetNotFoundError } from './bet.errors.js';
import { toAdminBet, toTransaction } from './bet.mappers.js';
import type { BetQueryDeps } from './bet.types.js';

export async function getBetForAdmin(deps: BetQueryDeps, id: SportsbookBet['id']) {
  const [[row], transactions] = await Promise.all([
    deps.drizzle.db.select().from(sportsbookBet).where(eq(sportsbookBet.id, id)),
    deps.drizzle.db
      .select()
      .from(sportsbookBetTransaction)
      .where(eq(sportsbookBetTransaction.betId, id))
      .orderBy(asc(sportsbookBetTransaction.createdAt), asc(sportsbookBetTransaction.id)),
  ]);
  if (!row) {
    throw new SportsbookBetNotFoundError(id);
  }
  return { ...toAdminBet(row), transactions: transactions.map(toTransaction) };
}
