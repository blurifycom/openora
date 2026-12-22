import type { AdminTxRow, AdminPlayerSummary, AdminTxDetail } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import type { TransactionFilter } from '../contract/index.js';
import { TransactionNotFoundError } from './backoffice.errors.js';
import type { BackofficeDeps } from './get-stats.service.js';

function toAdminTransaction(r: AdminTxRow, player?: AdminPlayerSummary) {
  return {
    ...serializeRow(r, { dateFields: ['createdAt'] }),
    playerId: player?.playerId ?? null,
    playerEmail: player?.email ?? null,
  };
}

function toAdminTransactionDetail(r: AdminTxDetail, player?: AdminPlayerSummary) {
  return {
    ...serializeRow(r, { dateFields: ['createdAt', 'reviewedAt'] }),
    playerId: player?.playerId ?? null,
    playerEmail: player?.email ?? null,
    playerUsername: player?.username ?? null,
    playerKycStatus: player?.kycStatus ?? null,
  };
}

async function filteredUserIds(
  deps: BackofficeDeps,
  { player, userId }: Pick<TransactionFilter, 'player' | 'userId'>,
) {
  if (!player) {
    return userId ? [userId] : undefined;
  }
  const resolved = await deps.users.findPlayerIds(player);
  return userId ? resolved.filter((id) => id === userId) : resolved;
}

export async function listTransactions(deps: BackofficeDeps, filters: TransactionFilter) {
  const {
    page,
    limit,
    userId,
    type,
    currency,
    rail,
    status,
    dateFrom,
    dateTo,
    amountMin,
    amountMax,
    player,
    search,
    sortBy,
    sortOrder,
  } = filters;

  const userIds = await filteredUserIds(deps, { player, userId });
  if (userIds?.length === 0) {
    return { items: [], total: 0, page, limit };
  }

  const { rows, total } = await deps.reporting.listTransactions({
    page,
    limit,
    userIds,
    type,
    currency,
    rail,
    status,
    dateFrom: dateFrom ? new Date(dateFrom) : undefined,
    dateTo: dateTo ? new Date(dateTo) : undefined,
    amountMin,
    amountMax,
    search,
    sortBy,
    sortOrder,
  });

  const players = await lookupPlayerMap(
    deps,
    rows.map((r) => r.userId),
  );
  return {
    items: rows.map((r) => toAdminTransaction(r, players.get(r.userId))),
    total,
    page,
    limit,
  };
}

export async function getTransaction(deps: BackofficeDeps, id: string) {
  const row = await deps.reporting.getTransaction(id);
  if (!row) {
    throw new TransactionNotFoundError(id);
  }
  const players = await lookupPlayerMap(deps, [row.userId]);
  return toAdminTransactionDetail(row, players.get(row.userId));
}

async function lookupPlayerMap(
  deps: BackofficeDeps,
  userIds: string[],
): Promise<Map<string, AdminPlayerSummary>> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) {
    return new Map();
  }
  const summaries = await deps.users.lookupPlayers(unique);
  return new Map(summaries.map((s) => [s.userId, s]));
}
