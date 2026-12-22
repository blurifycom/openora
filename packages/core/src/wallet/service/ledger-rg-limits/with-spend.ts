import { sql, eq, and, inArray, gte } from 'drizzle-orm';
import {
  type User,
  type LimitType,
  type LimitPeriod,
  RgRateUnavailableError,
} from '@openora/core/contracts';
import { moneyCompare, sumInPivot, moneyAdd, foldAsync } from '@openora/core/server';
import {
  walletTransaction,
  wallet,
  type PlayLeg,
  LOSS_LEGS,
  WAGER_LEGS,
} from '../../schema/index.js';
import { depositedAt } from '../shared/deposited-at.js';
import type { RgLimitsDb, RgLimitsDeps } from './deps.js';
import type { SpendWindow, WindowTotals } from './ledger-rg-limits.types.js';

const earliestOf = (windows: readonly SpendWindow[]) =>
  new Date(Math.min(...windows.map(({ from }) => from.getTime())));

async function depositTotals(db: RgLimitsDb, userId: User['id'], windows: readonly SpendWindow[]) {
  const totals = windows.map(
    ({ from }) =>
      sql`coalesce(sum(${walletTransaction.amount}) filter (where ${depositedAt()} >= ${from}), 0)::text`,
  );
  return db
    .select({
      currency: walletTransaction.currency,
      totals: sql<string[]>`array[${sql.join(totals, sql`, `)}]`,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'deposit'),
        inArray(walletTransaction.status, ['completed', 'pending']),
        gte(depositedAt(), earliestOf(windows)),
      ),
    )
    .groupBy(walletTransaction.currency);
}

const legSums = (from: Date, index: number) => sql`
  sum(signed) filter (where type = 'bet' and created_at >= ${from})
    as ${sql.identifier(`stake_${index}`)},
  sum(signed) filter (where type = 'bet_reversal' and created_at >= ${from})
    as ${sql.identifier(`reversal_${index}`)},
  sum(signed) filter (where type in ('win', 'win_reversal') and created_at >= ${from})
    as ${sql.identifier(`win_${index}`)}`;

function playTotal({ type, from }: SpendWindow, index: number) {
  const stake = sql.identifier(`stake_${index}`);
  const reversal = sql.identifier(`reversal_${index}`);
  const win = type === 'loss' ? sql.identifier(`win_${index}`) : sql`null::numeric`;
  return sql`greatest(sum(
    case when external_round_id is not null
      and ${stake} is not null
      and coalesce(${reversal}, ${win}) is not null
      and coalesce(opened_at >= ${from}, true)
    then greatest(${stake} + coalesce(${reversal}, 0), 0) + coalesce(${win}, 0)
    else coalesce(${stake}, 0) + greatest(coalesce(${win}, 0), 0) end
  ), 0)::text`;
}

async function playTotals(db: RgLimitsDb, userId: User['id'], windows: readonly SpendWindow[]) {
  const legs: readonly PlayLeg[] = windows.some(({ type }) => type === 'loss')
    ? LOSS_LEGS
    : WAGER_LEGS;
  const types = sql.join(
    legs.map((leg) => sql`(${leg.type}, ${leg.direction})`),
    sql`, `,
  );
  const starts = [...new Set(windows.map(({ from }) => from.getTime()))];
  const sums = starts.map((start, index) => legSums(new Date(start), index));
  const totals = windows.map((window) => playTotal(window, starts.indexOf(window.from.getTime())));
  const result = await db.execute<WindowTotals>(sql`
    with legs as (
      select t.wallet_id, t.provider_name, t.external_round_id, t.currency, t.type, t.created_at,
        case when t.direction = 'debit' then t.amount else -t.amount end as signed
      from ${walletTransaction} t
      join ${wallet} w on w.id = t.wallet_id
      where w.user_id = ${userId}
        and t.status = 'completed'
        and t.created_at >= ${earliestOf(windows)}
        and (t.type, t.direction) in (${types})
    ),
    rounds as (
      select wallet_id, provider_name, external_round_id, currency,
        bool_or(type = 'bet') and bool_or(type <> 'bet') as settled,
        ${sql.join(sums, sql`, `)}
      from legs
      group by wallet_id, provider_name, external_round_id, currency
    ),
    opened as materialized (
      select r.*, case when r.settled then (
        select min(p.created_at)
        from ${walletTransaction} p
        where p.wallet_id = r.wallet_id
          and p.provider_name = r.provider_name
          and p.external_round_id = r.external_round_id
          and p.type = 'bet' and p.status = 'completed'
      ) end as opened_at
      from rounds r
    )
    select currency, array[${sql.join(totals, sql`, `)}] as totals
    from opened
    group by currency
  `);
  return result.rows;
}

export async function withSpend<W extends SpendWindow>(
  db: RgLimitsDb,
  userId: User['id'],
  windows: readonly W[],
) {
  const deposits = windows.filter(({ type }) => type === 'deposit');
  const play = windows.filter(({ type }) => type !== 'deposit');
  const depositRows = deposits.length > 0 ? await depositTotals(db, userId, deposits) : [];
  const playRows = play.length > 0 ? await playTotals(db, userId, play) : [];
  return windows.map((window) => {
    const [rows, asked] = window.type === 'deposit' ? [depositRows, deposits] : [playRows, play];
    const index = asked.indexOf(window);
    const spent = rows
      .map(({ currency, totals }) => ({ currency, total: totals[index] }))
      .filter(({ total }) => moneyCompare(total, '0') !== 0);
    return { ...window, spent };
  });
}

export async function spendFor(
  deps: RgLimitsDeps,
  db: unknown,
  {
    userId,
    type,
    period,
    from,
    limitCurrency,
  }: {
    userId: User['id'];
    type: LimitType;
    period: LimitPeriod;
    from: Date;
    limitCurrency: string;
  },
): Promise<string> {
  const conn = db as RgLimitsDb;
  const [{ spent }] = await withSpend(conn, userId, [{ type, period, from }]);
  return foldAsync(spent, {
    seed: '0',
    step: async (used, row) => {
      const priced = await sumInPivot([row], limitCurrency, deps.rates, conn);
      if (priced === null) {
        throw new RgRateUnavailableError(type, period, row.currency, limitCurrency);
      }
      return moneyAdd(used, priced);
    },
  });
}
