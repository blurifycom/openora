import { type SQLWrapper, sql, eq, and, gte, inArray } from 'drizzle-orm';
import type { WalletWindowTotals, WalletWindowMetric, User } from '@openora/core/contracts';
import { walletTransaction, wallet, LOSS_LEGS } from '../../schema/index.js';
import { depositedAt } from '../shared/deposited-at.js';
import { type WalletReaderDeps, readerDb, pricedTotal } from './deps.js';

function totalsSince(amount: SQLWrapper, countedAt: SQLWrapper, windowStarts: readonly Date[]) {
  const totals = windowStarts.map(
    (start) =>
      sql`greatest(coalesce(sum(${amount}) filter (where ${countedAt} >= ${start}), 0), 0)::text`,
  );
  return sql<string[]>`array[${sql.join(totals, sql`, `)}]`;
}

export async function getMoneyByWindow(
  deps: WalletReaderDeps,
  userId: User['id'],
  windowStarts: readonly Date[],
  tx?: unknown,
): Promise<WalletWindowTotals[]> {
  const earliest = windowStarts.reduce<Date | null>(
    (min, start) => (min === null || start < min ? start : min),
    null,
  );
  if (earliest === null) {
    return [];
  }
  const db = readerDb(deps, tx);
  const deposits = await db
    .select({
      currency: walletTransaction.currency,
      totals: totalsSince(walletTransaction.amount, depositedAt(), windowStarts),
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
        gte(depositedAt(), earliest),
      ),
    )
    .groupBy(walletTransaction.currency);
  const metric = sql<WalletWindowMetric>`case when ${walletTransaction.type} in ('win', 'win_reversal') then 'wins' else 'bets' end`;
  const signedAmount = sql`case when ${walletTransaction.type} in ('bet_reversal', 'win_reversal') then -${walletTransaction.amount} else ${walletTransaction.amount} end`;
  const play = await db
    .select({
      metric,
      currency: walletTransaction.currency,
      totals: totalsSince(signedAmount, walletTransaction.createdAt, windowStarts),
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.status, 'completed'),
        inArray(
          walletTransaction.type,
          LOSS_LEGS.map((leg) => leg.type),
        ),
        gte(walletTransaction.createdAt, earliest),
      ),
    )
    .groupBy(metric, walletTransaction.currency);
  return [...deposits.map((row) => ({ ...row, metric: 'deposits' as const })), ...play];
}

export async function getTurnoverSince(
  deps: WalletReaderDeps,
  userId: User['id'],
  since: Date,
): Promise<string | null> {
  const rows = await deps.drizzle.db
    .select({
      currency: walletTransaction.currency,
      total: sql<string>`greatest(sum(case when ${walletTransaction.type} = 'bet' then ${walletTransaction.amount} else -${walletTransaction.amount} end), 0)`,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        inArray(walletTransaction.type, ['bet', 'bet_reversal']),
        eq(walletTransaction.status, 'completed'),
        gte(walletTransaction.createdAt, since),
      ),
    )
    .groupBy(walletTransaction.currency);
  return pricedTotal(deps, rows);
}
