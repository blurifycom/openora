import { eq, and, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListSportsbookDebtsInput } from '../../contract/index.js';
import { sportsbookPlayerDebt } from '../../schema/index.js';
import { toDebt } from './debt.mappers.js';
import type { DebtDeps } from './debt.types.js';
import { holdActiveSql } from './hold-active-sql.js';

export async function listSportsbookDebts(
  deps: DebtDeps,
  { page, limit, status, userId }: ListSportsbookDebtsInput,
) {
  const where = and(
    status ? eq(sportsbookPlayerDebt.status, status) : undefined,
    userId ? eq(sportsbookPlayerDebt.userId, userId) : undefined,
  );
  const [rows, [{ total }]] = await Promise.all([
    deps.drizzle.db
      .select({ debt: sportsbookPlayerDebt, holdActive: holdActiveSql })
      .from(sportsbookPlayerDebt)
      .where(where)
      .orderBy(desc(sportsbookPlayerDebt.updatedAt), desc(sportsbookPlayerDebt.id))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ total: count() }).from(sportsbookPlayerDebt).where(where),
  ]);
  return {
    items: rows.map((r) => toDebt(r.debt, r.holdActive)),
    total: Number(total),
    page,
    limit,
  };
}
