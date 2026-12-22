import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { ListSportsbookBetsInput } from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import { toBet } from './bet.mappers.js';
import type { BetQueryDeps } from './bet.types.js';
import { listBetsPage } from './list-bets-page.js';

export async function listOwnBets(
  deps: BetQueryDeps,
  userId: User['id'],
  input: ListSportsbookBetsInput,
) {
  const { items, ...page } = await listBetsPage(deps, input, [eq(sportsbookBet.userId, userId)]);
  return { ...page, items: items.map(toBet) };
}
