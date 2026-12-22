import { eq, asc } from 'drizzle-orm';
import { type DrizzleTx, moneySubtract, moneyAdd, moneyEquals } from '@openora/core/server';
import {
  type SportsbookPlayerDebtRow,
  sportsbookDebtShortfall,
  sportsbookBet,
} from '../../schema/index.js';
import { unconsumed } from './unconsumed.js';

export async function listOutstandingShortfalls(tx: DrizzleTx, debt: SportsbookPlayerDebtRow) {
  const shortfalls = await tx
    .select({
      id: sportsbookDebtShortfall.id,
      type: sportsbookDebtShortfall.type,
      amount: sportsbookDebtShortfall.amount,
      provider: sportsbookBet.provider,
      providerBetId: sportsbookBet.providerBetId,
    })
    .from(sportsbookDebtShortfall)
    .innerJoin(sportsbookBet, eq(sportsbookBet.id, sportsbookDebtShortfall.betId))
    .where(eq(sportsbookDebtShortfall.debtId, debt.id))
    .orderBy(asc(sportsbookDebtShortfall.seq));
  const rest = unconsumed(shortfalls, moneySubtract(debt.owed, debt.outstanding));
  const total = rest.reduce((sum, shortfall) => moneyAdd(sum, shortfall.remaining), '0');
  if (!moneyEquals(total, debt.outstanding)) {
    throw new Error('sportsbook debt: its shortfalls do not add up to what is outstanding');
  }
  return rest;
}
