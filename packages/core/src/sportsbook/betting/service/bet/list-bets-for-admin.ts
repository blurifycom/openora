import { eq } from 'drizzle-orm';
import type { ListAdminSportsbookBetsInput } from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import { toAdminBet } from './bet.mappers.js';
import type { BetQueryDeps } from './bet.types.js';
import { listBetsPage } from './list-bets-page.js';

export async function listBetsForAdmin(deps: BetQueryDeps, input: ListAdminSportsbookBetsInput) {
  const filters = [
    input.userId ? eq(sportsbookBet.userId, input.userId) : undefined,
    input.provider ? eq(sportsbookBet.provider, input.provider) : undefined,
    input.providerBetId ? eq(sportsbookBet.providerBetId, input.providerBetId) : undefined,
  ].filter((filter) => filter !== undefined);
  const { items, ...page } = await listBetsPage(deps, input, filters);
  return { ...page, items: items.map(toAdminBet) };
}
