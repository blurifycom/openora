import { type SQL, and, eq, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListSportsbookBetsInput } from '../../contract/index.js';
import { sportsbookBet } from '../../schema/index.js';
import type { BetQueryDeps } from './bet.types.js';

export async function listBetsPage(
  deps: BetQueryDeps,
  { page, limit, status }: ListSportsbookBetsInput,
  filters: SQL[],
) {
  const where = and(...filters, status ? eq(sportsbookBet.status, status) : undefined);
  const [items, [{ total }]] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(sportsbookBet)
      .where(where)
      .orderBy(desc(sportsbookBet.createdAt), desc(sportsbookBet.id))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ total: count() }).from(sportsbookBet).where(where),
  ]);
  return { items, total: Number(total), page, limit };
}
