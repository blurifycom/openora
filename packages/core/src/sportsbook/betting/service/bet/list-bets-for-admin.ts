import { type SQL, eq } from 'drizzle-orm';
import type { ListAdminSportsbookBetsInput } from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import { toAdminBet } from './bet.mappers.js';
import type { BetQueryDeps } from './bet.types.js';
import { listBetsPage } from './list-bets-page.js';

export async function listBetsForAdmin(deps: BetQueryDeps, input: ListAdminSportsbookBetsInput) {
  const filters: SQL[] = [];
  if (input.userId) {
    filters.push(eq(sportsbookBet.userId, input.userId));
  }
  if (input.provider) {
    filters.push(eq(sportsbookBet.provider, input.provider));
  }
  if (input.providerBetId) {
    filters.push(eq(sportsbookBet.providerBetId, input.providerBetId));
  }
  const { items, ...page } = await listBetsPage(deps, input, filters);
  return { ...page, items: items.map(toAdminBet) };
}
