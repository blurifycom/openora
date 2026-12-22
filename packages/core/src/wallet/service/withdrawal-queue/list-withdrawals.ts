import { asc, desc, eq, and } from 'drizzle-orm';
import { normalizeKycStatus } from '@openora/core/contracts';
import { pageToOffset } from '@openora/core/server';
import type {
  WithdrawalQueueSummaryFilter,
  WithdrawalQueueFilter,
  WithdrawalQueueItem,
} from '../../contract/index.js';
import { type WalletTransaction, walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { withdrawalHeldUserIds } from '../withdrawal/is-withdrawal-held.js';
import { withdrawalLockedUserIds } from '../withdrawal/is-withdrawal-locked.js';
import { withdrawalConditions } from './withdrawal-conditions.js';
import { withdrawalRiskTags } from './withdrawal-risk-tags.js';

async function matchingWithdrawals(
  deps: WalletDeps,
  filters: WithdrawalQueueSummaryFilter &
    Pick<WithdrawalQueueFilter, 'status' | 'sortBy' | 'sortOrder'>,
  {
    statuses,
    withPlayers,
  }: { statuses?: readonly WalletTransaction['status'][]; withPlayers: boolean },
) {
  const db = deps.drizzle.db;
  const conditions = await withdrawalConditions(deps, filters, statuses);

  const wdSortBy = filters.sortBy ?? 'createdAt';
  const wdDir = (filters.sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const WD_SORT_COLS = {
    createdAt: walletTransaction.createdAt,
    amount: walletTransaction.amount,
    status: walletTransaction.status,
    currency: walletTransaction.currency,
    rail: walletTransaction.rail,
    reviewedAt: walletTransaction.reviewedAt,
  } as const;
  const rows = await db
    .select({ tx: walletTransaction, userId: wallet.userId })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(and(...conditions))
    .orderBy(wdDir(WD_SORT_COLS[wdSortBy]), desc(walletTransaction.id));

  const userIds = [...new Set(rows.map((r) => r.userId))];
  const needsPlayers = withPlayers || filters.kycStatus !== undefined;
  const summaries =
    deps.directory && needsPlayers ? await deps.directory.lookupPlayers(userIds) : [];
  const byUserId = new Map(summaries.map((s) => [s.userId, s]));

  const kycStatusFilter = filters.kycStatus ? normalizeKycStatus(filters.kycStatus) : undefined;
  const matching = kycStatusFilter
    ? rows.filter((r) => {
        const kycStatus = byUserId.get(r.userId)?.kycStatus;
        return kycStatus !== undefined && kycStatus !== null
          ? normalizeKycStatus(kycStatus) === kycStatusFilter
          : false;
      })
    : rows;

  return { matching, byUserId };
}

export async function listWithdrawals(deps: WalletDeps, filters: WithdrawalQueueFilter) {
  const { page, limit } = filters;
  const { matching, byUserId } = await matchingWithdrawals(deps, filters, { withPlayers: true });

  const start = pageToOffset(page, limit);
  const pageRows = matching.slice(start, start + limit);

  const pageUserIds = [...new Set(pageRows.map((r) => r.userId))];
  const [riskTags, lockedUserIds, heldUserIds] = await Promise.all([
    withdrawalRiskTags(
      deps,
      pageRows.map((r) => r.tx),
    ),
    withdrawalLockedUserIds(deps, pageUserIds),
    withdrawalHeldUserIds(deps, pageUserIds),
  ]);

  const items: WithdrawalQueueItem[] = pageRows.map((r) => {
    const summary = byUserId.get(r.userId);
    return {
      transactionId: r.tx.id,
      userId: r.userId,
      playerId: summary?.playerId ?? null,
      username: summary?.username ?? '',
      amount: r.tx.amount,
      fee: r.tx.fee,
      currency: r.tx.currency,
      network: r.tx.network,
      rail: r.tx.rail ?? null,
      status: r.tx.status,
      kycStatus: summary?.kycStatus ?? null,
      riskTags: riskTags.get(r.tx.id) ?? [],
      withdrawalLocked: lockedUserIds.has(r.userId),
      withdrawalHeld: heldUserIds.has(r.userId),
      requestedAt: r.tx.createdAt.toISOString(),
      destinationAddress: r.tx.destinationAddress,
      destinationTag: r.tx.destinationTag,
      txHash: r.tx.txHash,
    };
  });

  return { items, total: matching.length, page, limit };
}
