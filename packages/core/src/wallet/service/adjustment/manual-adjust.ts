import { eq } from 'drizzle-orm';
import {
  type User,
  type Player,
  type ClientMeta,
  resolveExchangeRatePivot,
} from '@openora/core/contracts';
import { MONEY_ZERO, findOneOrThrow, type DrizzleTx, moneyCompare } from '@openora/core/server';
import type { ManualAdjustmentDirection, TransactionResult } from '../../contract/index.js';
import { type Wallet, wallet, type WalletTransaction } from '../../schema/index.js';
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

type ManualAdjustment = {
  adminId: User['id'];
  userId: User['id'];
  direction: ManualAdjustmentDirection;
  amount: string;
  currency: string;
  reason: string;
  idempotencyKey: string;
} & ClientMeta;

type PivotAmount = { pivotAmount: string; pivotCurrency: string };

export async function manualAdjust(
  deps: WalletDeps,
  adjustment: ManualAdjustment,
): Promise<TransactionResult> {
  const playerId = await deps.identityReader.getPlayerIdByUserId(adjustment.userId);
  if (!playerId) {
    throw new PlayerNotFoundError(adjustment.userId);
  }
  return deps.drizzle.db.transaction((txn) =>
    commitManualAdjustment(deps, txn, adjustment, playerId),
  );
}

async function commitManualAdjustment(
  deps: WalletDeps,
  txn: DrizzleTx,
  adjustment: ManualAdjustment,
  playerId: Player['id'],
): Promise<TransactionResult> {
  const { adminId, direction, amount, currency, idempotencyKey } = adjustment;
  const walletRecord = await lockOrOpenWallet(txn, adjustment);

  const existing = await findByIdempotencyKey(
    txn,
    walletRecord.id,
    namespacedIdempotencyKey(MANUAL_ADJUSTMENT_IDEMPOTENCY_NAMESPACE, idempotencyKey),
  );
  if (existing) {
    assertManualAdjustmentReplayMatches(existing, adjustment);
    return { transactionId: existing.id, status: existing.status };
  }

  const hold = await manualAdjustmentHold(deps, txn, amount, currency);
  const { row, replayed } = await insertManualAdjustment(deps, txn, walletRecord.id, {
    ...adjustment,
    isHeld: hold !== null,
  });
  const result = { transactionId: row.id, status: row.status };
  if (replayed) {
    assertManualAdjustmentReplayMatches(row, adjustment);
    return result;
  }
  if (hold) {
    await announceAdjustmentRequest(deps, txn, { ...adjustment, ...hold, row, playerId });
    return result;
  }

  const balance = await applyManualAdjustmentBalance(txn, {
    walletId: walletRecord.id,
    currency,
    amount,
    direction,
  });
  await stampBalanceAfter(txn, row.id, balance.amount);
  await recordAppliedManualAdjustment(deps, txn, {
    ...adjustment,
    row,
    balance: balance.amount,
    actorId: adminId,
    playerId,
  });
  return result;
}

function insertManualAdjustment(
  deps: WalletDeps,
  txn: DrizzleTx,
  walletId: Wallet['id'],
  {
    adminId,
    userId,
    direction,
    amount,
    currency,
    reason,
    idempotencyKey,
    isHeld,
  }: ManualAdjustment & { isHeld: boolean },
) {
  return insertIdempotentTransaction(deps, txn, {
    namespace: MANUAL_ADJUSTMENT_IDEMPOTENCY_NAMESPACE,
    userId,
    walletId,
    rawIdempotencyKey: idempotencyKey,
    amount,
    currency,
    values: {
      walletId,
      type: direction === 'credit' ? 'manual_credit' : 'manual_debit',
      amount,
      currency,
      status: isHeld ? 'pending' : 'completed',
      direction,
      requestedBy: adminId,
      reviewedBy: isHeld ? null : adminId,
      reviewedAt: isHeld ? null : new Date(),
      reviewReason: reason,
    },
  });
}

async function lockOrOpenWallet(
  txn: DrizzleTx,
  { userId, currency, direction, amount }: ManualAdjustment,
) {
  const locked = (
    await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update')
  ).at(0);
  if (locked) {
    return locked;
  }
  if (direction === 'debit') {
    throw new InsufficientBalanceError(MONEY_ZERO, amount);
  }
  const [created] = await txn
    .insert(wallet)
    .values({ userId, currency })
    .onConflictDoNothing()
    .returning();
  return (
    created ??
    findOneOrThrow(
      await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update'),
      new WalletNotFoundError(userId),
    )
  );
}

async function announceAdjustmentRequest(
  deps: Pick<WalletDeps, 'audit' | 'events'>,
  txn: DrizzleTx,
  {
    row,
    adminId,
    userId,
    playerId,
    direction,
    amount,
    currency,
    reason,
    pivotAmount,
    pivotCurrency,
    ip,
    userAgent,
  }: ManualAdjustment & PivotAmount & { row: WalletTransaction; playerId: Player['id'] },
): Promise<void> {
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
      pivotAmount,
      pivotCurrency,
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
    pivotAmount,
    pivotCurrency,
    ip,
    userAgent,
  });
}

async function manualAdjustmentHold(
  deps: WalletDeps,
  txn: DrizzleTx,
  amount: string,
  currency: string,
): Promise<PivotAmount | null> {
  const threshold = deps.platformConfig?.wallet?.manualAdjustmentApprovalThreshold;
  if (threshold === undefined) {
    return null;
  }
  const pivotCurrency = resolveExchangeRatePivot(deps.platformConfig?.exchangeRate);
  const pivotAmount = await toPivotAmount(deps, { amount, currency, pivotCurrency }, txn);
  if (pivotAmount === null) {
    throw new WalletReferenceRateUnavailableError(currency, pivotCurrency);
  }
  return moneyCompare(pivotAmount, threshold) > 0 ? { pivotAmount, pivotCurrency } : null;
}

function assertManualAdjustmentReplayMatches(
  existing: WalletTransaction,
  { adminId, direction, amount, currency, reason }: ManualAdjustment,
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
