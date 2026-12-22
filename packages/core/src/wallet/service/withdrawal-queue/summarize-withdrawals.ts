import { inArray, sql, eq, and } from 'drizzle-orm';
import {
  type WithdrawalQueueSummaryFilter,
  type WithdrawalQueueSummary,
  QUEUED_WITHDRAWAL_STATUSES,
} from '../../contract/index.js';
import { wallet, walletTransaction } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { EMPTY_WITHDRAWAL_SUMMARY } from '../wallet.service.js';
import { withdrawalConditions } from './withdrawal-conditions.js';

export async function summarizeWithdrawals(
  deps: WalletDeps,
  filters: WithdrawalQueueSummaryFilter,
): Promise<WithdrawalQueueSummary> {
  const db = deps.drizzle.db;
  let kycUserIds: string[] | undefined;
  if (filters.kycStatus) {
    if (!deps.directory) {
      return EMPTY_WITHDRAWAL_SUMMARY;
    }
    kycUserIds = await deps.directory.findUserIdsByKycStatus(filters.kycStatus);
    if (kycUserIds.length === 0) {
      return EMPTY_WITHDRAWAL_SUMMARY;
    }
  }

  const conditions = await withdrawalConditions(deps, filters, QUEUED_WITHDRAWAL_STATUSES);
  if (kycUserIds) {
    conditions.push(inArray(wallet.userId, kycUserIds));
  }

  const [[overall], totalsRows] = await Promise.all([
    db
      .select({
        pendingCount: sql<string>`count(*) filter (where ${walletTransaction.status} = 'pending')`,
        onHoldCount: sql<string>`count(*) filter (where ${walletTransaction.status} = 'on_hold')`,
        avgPendingWaitSeconds: sql<
          string | null
        >`avg(extract(epoch from now() - ${walletTransaction.createdAt})) filter (where ${walletTransaction.status} = 'pending')`,
      })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(and(...conditions)),
    db
      .select({
        currency: walletTransaction.currency,
        total: sql<string>`coalesce(sum(${walletTransaction.amount}), 0)`,
      })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(and(...conditions))
      .groupBy(walletTransaction.currency),
  ]);

  return {
    pendingCount: Number(overall?.pendingCount ?? 0),
    onHoldCount: Number(overall?.onHoldCount ?? 0),
    queuedTotals: totalsRows
      .map((r) => ({ currency: r.currency, amount: r.total }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
    avgPendingWaitSeconds:
      overall?.avgPendingWaitSeconds === null || overall?.avgPendingWaitSeconds === undefined
        ? null
        : Number(overall.avgPendingWaitSeconds),
  };
}
