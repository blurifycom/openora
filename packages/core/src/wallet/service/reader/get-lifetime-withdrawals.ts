import { count, eq, and, gt, inArray, sum, gte, notInArray } from 'drizzle-orm';
import {
  DAY_MS,
  type WalletLifetimeWithdrawals,
  type WalletTransactionStatus,
  type WalletWithdrawalRequests,
  type User,
} from '@openora/core/contracts';
import { walletTransaction, wallet } from '../../schema/index.js';
import { IN_FLIGHT_TRANSACTION_STATUSES } from '../asset/delete-wallet-asset.js';
import { VELOCITY_IGNORED_STATUSES } from '../auto-approval/frequent-withdrawal-wallet-ids.js';
import { type WalletReaderDeps, pricedTotal } from './deps.js';

export async function getWithdrawalCountInWindow(
  deps: WalletReaderDeps,
  userId: User['id'],
  windowDays: number,
): Promise<number> {
  const since = new Date(Date.now() - windowDays * DAY_MS);
  const [row] = await deps.drizzle.db
    .select({ n: count() })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'withdrawal'),
        eq(walletTransaction.status, 'completed'),
        gt(walletTransaction.createdAt, since),
      ),
    );
  return Number(row?.n ?? 0);
}

export async function getWithdrawalCountsInWindow(
  deps: WalletReaderDeps,
  userIds: string[],
  windowDays: number,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (userIds.length === 0) {
    return result;
  }
  const since = new Date(Date.now() - windowDays * DAY_MS);
  const rows = await deps.drizzle.db
    .select({ userId: wallet.userId, n: count() })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        inArray(wallet.userId, userIds),
        eq(walletTransaction.type, 'withdrawal'),
        eq(walletTransaction.status, 'completed'),
        gt(walletTransaction.createdAt, since),
      ),
    )
    .groupBy(wallet.userId);
  for (const row of rows) {
    result.set(row.userId, Number(row.n));
  }
  return result;
}

export async function getLifetimeWithdrawals(
  deps: WalletReaderDeps,
  userId: User['id'],
): Promise<WalletLifetimeWithdrawals> {
  const rows = await deps.drizzle.db
    .select({
      status: walletTransaction.status,
      currency: walletTransaction.currency,
      total: sum(walletTransaction.amount),
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'withdrawal'),
        inArray(walletTransaction.status, ['completed', ...IN_FLIGHT_TRANSACTION_STATUSES]),
      ),
    )
    .groupBy(walletTransaction.status, walletTransaction.currency);
  const pricedIn = (statuses: readonly WalletTransactionStatus[]) =>
    pricedTotal(
      deps,
      rows.filter((row) => statuses.includes(row.status)),
    );
  return {
    completed: await pricedIn(['completed']),
    open: await pricedIn(IN_FLIGHT_TRANSACTION_STATUSES),
    pivotCurrency: deps.pivotCurrency,
  };
}

export async function getWithdrawalRequestsSince(
  deps: WalletReaderDeps,
  userId: User['id'],
  since: Date,
): Promise<WalletWithdrawalRequests> {
  const rows = await deps.drizzle.db
    .select({
      currency: walletTransaction.currency,
      requests: count(),
      total: sum(walletTransaction.amount),
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'withdrawal'),
        gte(walletTransaction.createdAt, since),
        notInArray(walletTransaction.status, [...VELOCITY_IGNORED_STATUSES]),
      ),
    )
    .groupBy(walletTransaction.currency);
  return {
    count: rows.reduce((total, row) => total + row.requests, 0),
    pivotAmount: await pricedTotal(deps, rows),
    pivotCurrency: deps.pivotCurrency,
  };
}
