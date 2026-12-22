import { eq } from 'drizzle-orm';
import { type User, type ClientMeta, resolveExchangeRatePivot } from '@openora/core/contracts';
import { MONEY_ZERO, findOneOrThrow, type DrizzleTx, moneyCompare } from '@openora/core/server';
import type { ManualAdjustmentDirection, TransactionResult } from '../../contract/index.js';
import { wallet, type WalletTransaction } from '../../schema/index.js';
import { stampBalanceAfter } from '../shared/credit-wallet-balance.js';
import type { WalletDeps } from '../shared/deps.js';
import {
  findByIdempotencyKey,
  namespacedIdempotencyKey,
  insertIdempotentTransaction,
  assertSameIdempotentRequest,
} from '../shared/insert-idempotent-transaction.js';
import { toReferenceDto, toPivotAmount } from '../shared/reference-snapshot.js';
import {
  PlayerNotFoundError,
  InsufficientBalanceError,
  WalletNotFoundError,
  WalletReferenceRateUnavailableError,
  IdempotencyKeyReuseError,
} from '../shared/shared.errors.js';
import { applyManualAdjustmentBalance } from './apply-manual-adjustment-balance.js';
import { recordAppliedManualAdjustment } from './record-applied-manual-adjustment.js';

const MANUAL_ADJUSTMENT_IDEMPOTENCY_NAMESPACE = 'manual-adjustment';

export async function manualAdjust(
  deps: WalletDeps,
  {
    adminId,
    userId,
    direction,
    amount,
    currency,
    reason,
    idempotencyKey,
    ip,
    userAgent,
  }: {
    adminId: User['id'];
    userId: User['id'];
    direction: ManualAdjustmentDirection;
    amount: string;
    currency: string;
    reason: string;
    idempotencyKey: string;
  } & ClientMeta,
): Promise<TransactionResult> {
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    throw new PlayerNotFoundError(userId);
  }

  return deps.drizzle.db.transaction(async (txn) => {
    let walletRecord = (
      await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update')
    ).at(0);
    if (!walletRecord) {
      if (direction === 'debit') {
        throw new InsufficientBalanceError(MONEY_ZERO, amount);
      }
      const [created] = await txn
        .insert(wallet)
        .values({ userId, currency })
        .onConflictDoNothing()
        .returning();
      walletRecord =
        created ??
        findOneOrThrow(
          await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update'),
          new WalletNotFoundError(userId),
        );
    }

    const existing = await findByIdempotencyKey(
      txn,
      walletRecord.id,
      namespacedIdempotencyKey(MANUAL_ADJUSTMENT_IDEMPOTENCY_NAMESPACE, idempotencyKey),
    );
    const request = { adminId, direction, amount, currency, reason };
    if (existing) {
      assertManualAdjustmentReplayMatches(existing, request);
      return { transactionId: existing.id, status: existing.status };
    }

    const hold = await manualAdjustmentHold(deps, txn, amount, currency);
    const { row, replayed } = await insertIdempotentTransaction(deps, txn, {
      namespace: MANUAL_ADJUSTMENT_IDEMPOTENCY_NAMESPACE,
      userId,
      walletId: walletRecord.id,
      rawIdempotencyKey: idempotencyKey,
      amount,
      currency,
      values: {
        walletId: walletRecord.id,
        type: direction === 'credit' ? 'manual_credit' : 'manual_debit',
        amount,
        currency,
        status: hold ? 'pending' : 'completed',
        direction,
        requestedBy: adminId,
        reviewedBy: hold ? null : adminId,
        reviewedAt: hold ? null : new Date(),
        reviewReason: reason,
      },
    });
    if (replayed) {
      assertManualAdjustmentReplayMatches(row, request);
      return { transactionId: row.id, status: row.status };
    }

    if (hold) {
      await deps.audit.recordInTransaction(txn, {
        actorId: adminId,
        actorType: 'admin',
        action: 'wallet.manual_adjustment.requested',
        resourceType: 'player',
        resourceId: playerId,
        before: null,
        after: {
          transactionId: row.id,
          direction,
          amount,
          currency,
          pivotAmount: hold.pivotAmount,
          pivotCurrency: hold.pivotCurrency,
          reason,
          reference: toReferenceDto(row),
        },
        ip,
        userAgent,
      });
      await deps.events.emitInTransaction(txn, 'wallet.manual_adjustment.requested', {
        userId,
        playerId,
        adminId,
        amount,
        currency,
        transactionId: row.id,
        direction,
        reason,
        pivotAmount: hold.pivotAmount,
        pivotCurrency: hold.pivotCurrency,
        ip,
        userAgent,
      });
      return { transactionId: row.id, status: row.status };
    }

    const balance = await applyManualAdjustmentBalance(txn, {
      walletId: walletRecord.id,
      currency,
      amount,
      direction,
    });
    await stampBalanceAfter(txn, row.id, balance.amount);
    await recordAppliedManualAdjustment(deps, txn, {
      row,
      amount,
      currency,
      balance: balance.amount,
      direction,
      actorId: adminId,
      userId,
      playerId,
      reason,
      ip,
      userAgent,
    });
    return { transactionId: row.id, status: row.status };
  });
}

async function manualAdjustmentHold(
  deps: WalletDeps,
  txn: DrizzleTx,
  amount: string,
  currency: string,
): Promise<{ pivotAmount: string; pivotCurrency: string } | null> {
  const threshold = deps.platformConfig?.wallet?.manualAdjustmentApprovalThreshold;
  if (threshold === undefined) {
    return null;
  }
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig?.exchangeRate);
  const pivotAmount = await toPivotAmount(deps, amount, currency, pivotCurrency, txn);
  if (pivotAmount === null) {
    throw new WalletReferenceRateUnavailableError(currency, pivotCurrency);
  }
  return moneyCompare(pivotAmount, threshold) > 0 ? { pivotAmount, pivotCurrency } : null;
}

function assertManualAdjustmentReplayMatches(
  existing: WalletTransaction,
  {
    adminId,
    direction,
    amount,
    currency,
    reason,
  }: {
    adminId: User['id'];
    direction: ManualAdjustmentDirection;
    amount: string;
    currency: string;
    reason: string;
  },
): void {
  if (
    existing.type !== (direction === 'credit' ? 'manual_credit' : 'manual_debit') ||
    (existing.requestedBy ?? existing.reviewedBy) !== adminId ||
    (existing.status !== 'rejected' && existing.reviewReason !== reason)
  ) {
    throw new IdempotencyKeyReuseError();
  }
  assertSameIdempotentRequest(existing, amount, currency);
}
