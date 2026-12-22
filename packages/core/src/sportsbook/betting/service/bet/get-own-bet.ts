import { and, eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { SportsbookBet } from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import { SportsbookBetNotFoundError } from './bet.errors.js';
import { toBet } from './bet.mappers.js';
import type { BetQueryDeps } from './bet.types.js';

export async function getOwnBet(
  deps: BetQueryDeps,
  userId: User['id'],
  id: SportsbookBet['id'],
): Promise<SportsbookBet> {
  const [row] = await deps.drizzle.db
    .select()
    .from(sportsbookBet)
    .where(and(eq(sportsbookBet.id, id), eq(sportsbookBet.userId, userId)));
  if (!row) {
    throw new SportsbookBetNotFoundError(id);
  }
  return toBet(row);
}
