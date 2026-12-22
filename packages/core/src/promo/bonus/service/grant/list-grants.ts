import { sql, eq, and, desc, count, asc } from 'drizzle-orm';
import type { BonusGrantLedgerReader, Uuid, PageQuery, Paginated } from '@openora/core/contracts';
import { pageToOffset, serializeRow } from '@openora/core/server';
import type { PlayerGrant, BonusBalance, PlayerGrantEntry } from '../../contract/index.js';
import { promoGrant, promoOffer, type PromoGrant, promoGrantEntry } from '../../schema/index.js';
import type { GrantReaderDeps } from '../shared/deps.js';
import { GrantNotFoundError } from './grant.errors.js';
import { COLUMNS, withOffer, toPlayerGrant, ENTRY_COLUMNS } from './grant.mappers.js';

export const bonusGrantLedger: BonusGrantLedgerReader = {
  ledgerRowsQuery: (userId) => sql`
    select
      ${promoGrant.id} as id,
      case ${promoGrant.source}
        when 'gift' then 'gift' when 'rain' then 'rain' when 'donation' then 'donation'
        when 'cashback' then 'cashback'
        else 'bonus'
      end as type,
      ${promoGrant.grantedAmount} as amount,
      ${promoGrant.currency} as currency,
      case
        when ${promoGrant.status} = 'pending' then 'pending'
        when ${promoGrant.status} = 'cancelled' or ${promoGrant.activatedAt} is null then 'cancelled'
        else 'completed'
      end as status,
      ${promoGrant.createdAt} as created_at
    from ${promoGrant}
    where ${promoGrant.userId} = ${userId}`,
};

export async function listGrants(
  deps: GrantReaderDeps,
  userId: Uuid,
  query: PageQuery & { status?: PlayerGrant['status'] },
): Promise<Paginated<PlayerGrant>> {
  const { page, limit } = query;
  const where =
    query.status === undefined
      ? eq(promoGrant.userId, userId)
      : and(eq(promoGrant.userId, userId), eq(promoGrant.status, query.status));
  const [rows, [total]] = await Promise.all([
    deps.drizzle.db
      .select(COLUMNS)
      .from(promoGrant)
      .leftJoin(promoOffer, withOffer)
      .where(where)
      .orderBy(desc(promoGrant.createdAt), desc(promoGrant.id))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(promoGrant).where(where),
  ]);
  return { items: rows.map(toPlayerGrant), total: Number(total?.n ?? 0), page, limit };
}

export async function listBonusBalances(
  deps: GrantReaderDeps,
  userId: Uuid,
  currency?: string,
): Promise<BonusBalance[]> {
  const rows = await deps.drizzle.db
    .select({
      currency: promoGrant.currency,
      bonus: sql<string>`sum(${promoGrant.bonusBalance})::text`,
      wageringRequired: sql<string>`sum(${promoGrant.wageringRequired})::text`,
      wageringProgress: sql<string>`sum(${promoGrant.wageringProgress})::text`,
      activeGrants: count(),
    })
    .from(promoGrant)
    .where(
      and(
        eq(promoGrant.userId, userId),
        eq(promoGrant.status, 'active'),
        currency === undefined ? undefined : eq(promoGrant.currency, currency),
      ),
    )
    .groupBy(promoGrant.currency)
    .orderBy(asc(promoGrant.currency));
  const attributed = await deps.drizzle.db
    .selectDistinctOn([promoGrant.currency], {
      currency: promoGrant.currency,
      maxBet: sql<string | null>`${promoGrant.terms} ->> 'maxBet'`,
    })
    .from(promoGrant)
    .where(
      and(
        eq(promoGrant.userId, userId),
        eq(promoGrant.status, 'active'),
        sql`${promoGrant.expiresAt} > now()`,
        currency === undefined ? undefined : eq(promoGrant.currency, currency),
      ),
    )
    .orderBy(
      asc(promoGrant.currency),
      asc(promoGrant.expiresAt),
      asc(promoGrant.createdAt),
      asc(promoGrant.id),
    );
  const maxBetByCurrency = new Map(attributed.map((row) => [row.currency, row.maxBet]));
  return rows.map((row) => ({
    ...row,
    activeGrants: Number(row.activeGrants),
    maxBet: maxBetByCurrency.get(row.currency) ?? null,
  }));
}

export async function listGrantEntries(
  deps: GrantReaderDeps,
  userId: Uuid,
  id: PromoGrant['id'],
  query: PageQuery,
): Promise<Paginated<PlayerGrantEntry>> {
  const { page, limit } = query;
  await getGrant(deps, userId, id);
  const where = and(eq(promoGrantEntry.grantId, id), eq(promoGrantEntry.userId, userId));
  const [rows, [total]] = await Promise.all([
    deps.drizzle.db
      .select(ENTRY_COLUMNS)
      .from(promoGrantEntry)
      .where(where)
      .orderBy(desc(promoGrantEntry.createdAt), desc(promoGrantEntry.id))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(promoGrantEntry).where(where),
  ]);
  const items = rows.map((row) =>
    serializeRow(row, {
      dateFields: ['createdAt'],
      decimalFields: ['bonusAmount', 'realAmount', 'wageringDelta', 'balanceAfter'],
    }),
  );
  return { items, total: Number(total?.n ?? 0), page, limit };
}

export async function getGrant(
  deps: GrantReaderDeps,
  userId: Uuid,
  id: PromoGrant['id'],
): Promise<PlayerGrant> {
  const [row] = await deps.drizzle.db
    .select(COLUMNS)
    .from(promoGrant)
    .leftJoin(promoOffer, withOffer)
    .where(and(eq(promoGrant.id, id), eq(promoGrant.userId, userId)));
  if (!row) {
    throw new GrantNotFoundError(id);
  }
  return toPlayerGrant(row);
}
