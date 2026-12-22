import { eq } from 'drizzle-orm';
import { type SportsbookBetRow, sportsbookBet } from '../../schema/index.js';
import { SportsbookBetNotFoundError } from './bet.errors.js';
import type { AlignDeps } from './bet.types.js';

export async function findAlignedBet(
  deps: AlignDeps,
  id: SportsbookBetRow['id'],
): Promise<SportsbookBetRow> {
  const [bet] = await deps.drizzle.db.select().from(sportsbookBet).where(eq(sportsbookBet.id, id));
  if (!bet) {
    throw new SportsbookBetNotFoundError(id);
  }
  return bet;
}
