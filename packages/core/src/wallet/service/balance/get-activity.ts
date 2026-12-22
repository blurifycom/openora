import { sql, eq, and, inArray, gte, desc } from 'drizzle-orm';
import { type User, DAY_MS } from '@openora/core/contracts';
import { QUEUED_WITHDRAWAL_STATUSES, OPEN_WITHDRAWALS_LIMIT } from '../../contract/index.js';
import { walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { getBalances } from './get-balance.js';

const ACTIVITY_TRANSACTION_TYPES = ['deposit', 'withdrawal', 'bet', 'win', 'win_reversal'] as const;

export async function getActivity(
  deps: WalletDeps,
  { userId, windowDays }: { userId: User['id']; windowDays: number },
) {
  const since = new Date(Date.now() - windowDays * DAY_MS);
  const [{ activeCurrency, balances }, totals, openWithdrawals] = await Promise.all([
    getBalances(deps, userId),
    completedTotalsSince(deps, userId, since),
    listOpenWithdrawals(deps, userId),
  ]);
  return { windowDays, activeCurrency, balances, totals, openWithdrawals };
}

function completedTotalsSince(deps: WalletDeps, userId: User['id'], since: Date) {
  const sumOf = (type: (typeof ACTIVITY_TRANSACTION_TYPES)[number]) =>
    sql<string>`coalesce(sum(${walletTransaction.amount}) filter (where ${walletTransaction.type} = ${type}), 0)`;
  const countOf = (type: (typeof ACTIVITY_TRANSACTION_TYPES)[number]) =>
    sql<number>`count(*) filter (where ${walletTransaction.type} = ${type})`.mapWith(Number);
  return deps.drizzle.db
    .select({
      currency: walletTransaction.currency,
      deposits: sumOf('deposit'),
      depositCount: countOf('deposit'),
      withdrawals: sumOf('withdrawal'),
      withdrawalCount: countOf('withdrawal'),
      bets: sumOf('bet'),
      wins: sql<string>`greatest(${sumOf('win')} - ${sumOf('win_reversal')}, 0)`,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.status, 'completed'),
        inArray(walletTransaction.type, [...ACTIVITY_TRANSACTION_TYPES]),
        gte(walletTransaction.createdAt, since),
      ),
    )
    .groupBy(walletTransaction.currency)
    .orderBy(walletTransaction.currency);
}

async function listOpenWithdrawals(deps: WalletDeps, userId: User['id']) {
  const rows = await deps.drizzle.db
    .select({
      withdrawalId: walletTransaction.id,
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
      status: walletTransaction.status,
      createdAt: walletTransaction.createdAt,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'withdrawal'),
        inArray(walletTransaction.status, [...QUEUED_WITHDRAWAL_STATUSES]),
      ),
    )
    .orderBy(desc(walletTransaction.createdAt), desc(walletTransaction.id))
    .limit(OPEN_WITHDRAWALS_LIMIT);
  return rows.map(({ createdAt, ...row }) => ({ ...row, requestedAt: createdAt.toISOString() }));
}
