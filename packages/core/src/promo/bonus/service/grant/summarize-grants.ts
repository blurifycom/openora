import { and, eq, sql, count, gte, lte, or, inArray, type SQL } from 'drizzle-orm';
import {
  type BonusGrantSource,
  type BonusForfeitReason,
  dayRangeInstants,
  DAY_MS,
} from '@openora/core/contracts';
import { MONEY_ZERO, moneyAdd, sumMoney, type DrizzleService } from '@openora/core/server';
import {
  type GrantsSummaryCurrency,
  type GrantsSummaryInput,
  type GrantsSummary,
  resolveGrantsSummaryRange,
  GRANTS_EXPIRING_SOON_DAYS,
  GRANTS_SUMMARY_MAX_CURRENCIES,
} from '../../contract/index.js';
import { promoGrant, promoGrantEntry } from '../../schema/index.js';
import type { GrantsSummaryDeps } from '../shared/deps.js';

const grant = promoGrant;

const entry = promoGrantEntry;

type Counted = { count: number; amount: string };

const counted = (): Counted => ({ count: 0, amount: MONEY_ZERO });

const plus = <T extends Counted>(into: T, more: Counted): T => ({
  ...into,
  count: into.count + more.count,
  amount: moneyAdd(into.amount, more.amount),
});

function emptyCurrency(currency: string): GrantsSummaryCurrency {
  return {
    currency,
    granted: counted(),
    converted: counted(),
    expired: counted(),
    forfeited: { ...counted(), byReason: [] },
    cancelled: 0,
    bySource: [],
    outstanding: {
      activeGrants: 0,
      pendingGrants: 0,
      bonusBalance: MONEY_ZERO,
      wageringRemaining: MONEY_ZERO,
      expiringSoon: counted(),
    },
  };
}

type SourceTotals = GrantsSummaryCurrency['bySource'][number];

function withSource(
  row: GrantsSummaryCurrency,
  source: BonusGrantSource,
  change: (totals: SourceTotals) => SourceTotals,
): GrantsSummaryCurrency {
  const found = row.bySource.find((item) => item.source === source);
  const others = row.bySource.filter((item) => item !== found);
  return {
    ...row,
    bySource: [...others, change(found ?? { source, granted: counted(), converted: counted() })],
  };
}

function withReason(
  byReason: GrantsSummaryCurrency['forfeited']['byReason'],
  reason: BonusForfeitReason,
  total: number,
) {
  const found = byReason.find((item) => item.reason === reason);
  return [
    ...byReason.filter((item) => item !== found),
    { reason, count: (found?.count ?? 0) + total },
  ];
}

type Window = { from: Date; to: Date };

export async function summarizeGrants(
  deps: GrantsSummaryDeps,
  { currency, source, ...dates }: GrantsSummaryInput,
  now = new Date(),
): Promise<GrantsSummary> {
  const range = resolveGrantsSummaryRange(dates, now);
  const window = dayRangeInstants(range);
  const narrowed = and(
    currency ? eq(grant.currency, currency.toUpperCase()) : undefined,
    source ? eq(grant.source, source) : undefined,
  );
  const soon = new Date(now.getTime() + GRANTS_EXPIRING_SOON_DAYS * DAY_MS);
  const db = deps.drizzle.db;
  const [granted, ended, live] = await Promise.all([
    readActivatedTotals(db, window, narrowed),
    readClosedTotals(db, window, narrowed),
    readLiveTotals(db, soon, narrowed),
  ]);

  const currencies = foldByCurrency(granted, ended, live);
  return {
    ...range,
    currencies: currencies.slice(0, GRANTS_SUMMARY_MAX_CURRENCIES),
    truncated: currencies.length > GRANTS_SUMMARY_MAX_CURRENCIES,
  };
}

function readActivatedTotals(
  db: DrizzleService['db'],
  { from, to }: Window,
  narrowed: SQL | undefined,
) {
  return db
    .select({
      currency: grant.currency,
      source: grant.source,
      count: count(),
      amount: sumMoney(grant.grantedAmount),
    })
    .from(grant)
    .where(and(gte(grant.activatedAt, from), lte(grant.activatedAt, to), narrowed))
    .groupBy(grant.currency, grant.source);
}

function readClosedTotals(
  db: DrizzleService['db'],
  { from, to }: Window,
  narrowed: SQL | undefined,
) {
  return db
    .select({
      currency: grant.currency,
      source: grant.source,
      status: grant.status,
      reason: grant.forfeitReason,
      count: sql<number>`count(distinct ${grant.id})`.mapWith(Number),
      amount: sumMoney(sql`-${entry.bonusAmount}`),
    })
    .from(grant)
    .leftJoin(
      entry,
      and(
        eq(entry.grantId, grant.id),
        or(
          and(eq(grant.status, 'completed'), eq(entry.type, 'convert')),
          and(eq(grant.status, 'expired'), eq(entry.type, 'expire')),
          and(eq(grant.status, 'forfeited'), eq(entry.type, 'forfeit')),
        ),
      ),
    )
    .where(and(gte(grant.closedAt, from), lte(grant.closedAt, to), narrowed))
    .groupBy(grant.currency, grant.source, grant.status, grant.forfeitReason);
}

function readLiveTotals(db: DrizzleService['db'], soon: Date, narrowed: SQL | undefined) {
  const active = eq(grant.status, 'active');
  const expiringSoon = sql`${active} and ${grant.expiresAt} <= ${soon}`;
  return db
    .select({
      currency: grant.currency,
      activeGrants: sql<number>`count(*) filter (where ${active})`.mapWith(Number),
      pendingGrants: sql<number>`count(*) filter (where ${grant.status} = 'pending')`.mapWith(
        Number,
      ),
      bonusBalance: sumMoney(grant.bonusBalance, active),
      wageringRemaining: sumMoney(
        sql`${grant.wageringRequired} - ${grant.wageringProgress}`,
        active,
      ),
      expiringSoonCount: sql<number>`count(*) filter (where ${expiringSoon})`.mapWith(Number),
      expiringSoonAmount: sumMoney(grant.bonusBalance, expiringSoon),
    })
    .from(grant)
    .where(and(inArray(grant.status, ['pending', 'active']), narrowed))
    .groupBy(grant.currency);
}

function addGranted(
  row: GrantsSummaryCurrency,
  { source: cause, count: total, amount }: Awaited<ReturnType<typeof readActivatedTotals>>[number],
): GrantsSummaryCurrency {
  const figures = { count: total, amount };
  return withSource({ ...row, granted: plus(row.granted, figures) }, cause, (totals) => ({
    ...totals,
    granted: plus(totals.granted, figures),
  }));
}

function addClosed(
  row: GrantsSummaryCurrency,
  {
    source: cause,
    status,
    reason,
    count: total,
    amount,
  }: Awaited<ReturnType<typeof readClosedTotals>>[number],
): GrantsSummaryCurrency {
  const figures = { count: total, amount };
  if (status === 'completed') {
    return withSource({ ...row, converted: plus(row.converted, figures) }, cause, (totals) => ({
      ...totals,
      converted: plus(totals.converted, figures),
    }));
  }
  if (status === 'expired') {
    return { ...row, expired: plus(row.expired, figures) };
  }
  if (status === 'forfeited') {
    const forfeited = plus(row.forfeited, figures);
    return {
      ...row,
      forfeited: reason
        ? { ...forfeited, byReason: withReason(forfeited.byReason, reason, total) }
        : forfeited,
    };
  }
  return status === 'cancelled' ? { ...row, cancelled: row.cancelled + total } : row;
}

function foldByCurrency(
  granted: Awaited<ReturnType<typeof readActivatedTotals>>,
  ended: Awaited<ReturnType<typeof readClosedTotals>>,
  live: Awaited<ReturnType<typeof readLiveTotals>>,
): GrantsSummaryCurrency[] {
  const liveOf = new Map(live.map((row) => [row.currency, row]));
  const codes = [...new Set([...granted, ...ended, ...live].map((row) => row.currency))];
  return codes
    .toSorted((a, b) => a.localeCompare(b))
    .map((code) => {
      const activated = granted
        .filter((row) => row.currency === code)
        .reduce(addGranted, emptyCurrency(code));
      const row = ended.filter((closed) => closed.currency === code).reduce(addClosed, activated);
      return {
        ...row,
        bySource: row.bySource.toSorted((a, b) => a.source.localeCompare(b.source)),
        forfeited: {
          ...row.forfeited,
          byReason: row.forfeited.byReason.toSorted(
            (a, b) => b.count - a.count || a.reason.localeCompare(b.reason),
          ),
        },
        outstanding: outstandingOf(row, liveOf.get(code)),
      };
    });
}

function outstandingOf(
  row: GrantsSummaryCurrency,
  live: Awaited<ReturnType<typeof readLiveTotals>>[number] | undefined,
): GrantsSummaryCurrency['outstanding'] {
  if (!live) {
    return row.outstanding;
  }
  const { currency: _, expiringSoonCount, expiringSoonAmount, ...figures } = live;
  return { ...figures, expiringSoon: { count: expiringSoonCount, amount: expiringSoonAmount } };
}
