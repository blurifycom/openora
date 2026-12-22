import { eq, and, inArray, asc } from 'drizzle-orm';
import { HOUR_MS, normalizeKycStatus } from '@openora/core/contracts';
import {
  type WithdrawalsQueueInput,
  type WithdrawalsQueue,
  QUEUED_WITHDRAWAL_STATUSES,
  WITHDRAWAL_QUEUE_MAX_CURRENCIES,
  type QueuedWithdrawalStatus,
} from '../../contract/index.js';
import { walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { summarizeWithdrawals } from './summarize-withdrawals.js';
import { withdrawalRiskTags } from './withdrawal-risk-tags.js';

const hoursIn = (ms: number) => Math.round((Math.max(0, ms) / HOUR_MS) * 10) / 10;

export async function withdrawalQueueOverview(
  deps: WalletDeps,
  { status, limit }: WithdrawalsQueueInput,
  now = new Date(),
): Promise<WithdrawalsQueue> {
  const [summary, oldest] = await Promise.all([
    summarizeWithdrawals(deps, {}),
    oldestQueuedWithdrawals(deps, status ? [status] : QUEUED_WITHDRAWAL_STATUSES, limit),
  ]);
  return {
    pendingCount: summary.pendingCount,
    onHoldCount: summary.onHoldCount,
    queuedTotals: summary.queuedTotals.slice(0, WITHDRAWAL_QUEUE_MAX_CURRENCIES),
    avgPendingWaitHours:
      summary.avgPendingWaitSeconds === null ? null : hoursIn(summary.avgPendingWaitSeconds * 1000),
    oldest: oldest.map(({ requestedAt, ...item }) => ({
      ...item,
      requestedAt: requestedAt.toISOString(),
      waitHours: hoursIn(now.getTime() - requestedAt.getTime()),
    })),
  };
}

async function oldestQueuedWithdrawals(
  deps: WalletDeps,
  statuses: readonly QueuedWithdrawalStatus[],
  limit: number,
) {
  const rows = await deps.drizzle.db
    .select({
      id: walletTransaction.id,
      walletId: walletTransaction.walletId,
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
      status: walletTransaction.status,
      createdAt: walletTransaction.createdAt,
      userId: wallet.userId,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(walletTransaction.type, 'withdrawal'),
        inArray(walletTransaction.status, [...statuses]),
      ),
    )
    .orderBy(asc(walletTransaction.createdAt), asc(walletTransaction.id))
    .limit(limit);
  const userIds = [...new Set(rows.map((row) => row.userId))];
  const [players, riskTags] = await Promise.all([
    deps.directory && userIds.length > 0 ? deps.directory.lookupPlayers(userIds) : [],
    withdrawalRiskTags(deps, rows),
  ]);
  const playerByUserId = new Map(players.map((player) => [player.userId, player]));
  return rows.map((row) => {
    const player = playerByUserId.get(row.userId);
    return {
      withdrawalId: row.id,
      playerId: player?.playerId ?? null,
      amount: row.amount,
      currency: row.currency,
      status: row.status,
      requestedAt: row.createdAt,
      kycStatus: player?.kycStatus ? normalizeKycStatus(player.kycStatus) : null,
      riskTags: riskTags.get(row.id) ?? [],
    };
  });
}
