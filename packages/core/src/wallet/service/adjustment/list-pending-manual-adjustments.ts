import { and, inArray, eq, asc, count } from 'drizzle-orm';
import { resolveExchangeRatePivot } from '@openora/core/contracts';
import { pageToOffset, mapConcurrent } from '@openora/core/server';
import type { PendingManualAdjustment } from '../../contract/index.js';
import { walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { toPivotAmount } from '../shared/reference-snapshot.js';
import {
  MANUAL_ADJUSTMENT_TYPE_VALUES,
  manualAdjustmentDirection,
} from './manual-adjustment-direction.js';

export async function listPendingManualAdjustments(
  deps: WalletDeps,
  { page, limit }: { page: number; limit: number },
): Promise<{
  items: PendingManualAdjustment[];
  total: number;
  page: number;
  limit: number;
}> {
  const held = and(
    inArray(walletTransaction.type, MANUAL_ADJUSTMENT_TYPE_VALUES),
    eq(walletTransaction.status, 'pending'),
  );
  const [rows, [totals]] = await Promise.all([
    deps.drizzle.db
      .select({ tx: walletTransaction, userId: wallet.userId })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(held)
      .orderBy(asc(walletTransaction.createdAt), asc(walletTransaction.id))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ total: count() }).from(walletTransaction).where(held),
  ]);
  const playerIds = await deps.identityReader.getPlayerIdsByUserIdsSafe(
    rows.map(({ userId }) => userId),
  );
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig?.exchangeRate);
  const items = await mapConcurrent(rows, 8, async ({ tx, userId }) => ({
    transactionId: tx.id,
    userId,
    playerId: playerIds.get(userId) ?? null,
    direction: manualAdjustmentDirection(tx),
    amount: tx.amount,
    currency: tx.currency,
    pivotAmount: await toPivotAmount(deps, {
      amount: tx.amount,
      currency: tx.currency,
      pivotCurrency,
    }),
    pivotCurrency,
    reason: tx.reviewReason,
    requestedBy: tx.requestedBy,
    createdAt: tx.createdAt.toISOString(),
  }));
  return { items, total: totals?.total ?? 0, page, limit };
}
