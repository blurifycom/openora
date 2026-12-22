import { eq, and } from 'drizzle-orm';
import type { User, SwapQuote } from '@openora/core/contracts';
import { findOneOrThrow, moneyEquals, type DrizzleTx } from '@openora/core/server';
import {
  type WalletTransaction,
  wallet,
  walletTransaction,
  type Wallet,
} from '../../schema/index.js';
import { balanceKey } from '../shared/balance-key.js';
import { stampBalanceAfter } from '../shared/credit-wallet-balance.js';
import { debitWalletBalance } from '../shared/debit-wallet-balance.js';
import { railFor } from '../shared/payment-adapter-for.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import {
  WalletNotFoundError,
  IdempotencyKeyReuseError,
  InsufficientBalanceError,
} from '../shared/shared.errors.js';
import { type SwapDeps, type SwapResult, rateLimitSwap } from './deps.js';
import { assertPair } from './quote-swap.js';
import { refundSwap, settleSwap } from './reconcile-swap-status.js';

export async function swapCurrency(
  deps: SwapDeps,
  {
    userId,
    fromCurrency,
    toCurrency,
    fromAmount,
    quoteId,
    idempotencyKey,
  }: {
    userId: User['id'];
    fromCurrency: string;
    toCurrency: string;
    fromAmount: string;
    quoteId?: SwapQuote['quoteId'];
    idempotencyKey: NonNullable<WalletTransaction['idempotencyKey']>;
  },
): Promise<SwapResult> {
  await rateLimitSwap(deps, userId);
  assertPair(deps, fromCurrency, toCurrency);

  const { row, replayed } = await deps.drizzle.db.transaction(async (txn) => {
    const current = findOneOrThrow(
      await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update'),
      new WalletNotFoundError(userId),
    );

    const existing = await findSwapByIdempotencyKey(txn, current.id, idempotencyKey);
    if (existing) {
      assertSwapReplayMatches(existing, fromAmount, fromCurrency);
      return { row: existing, replayed: true };
    }

    const [inserted] = await txn
      .insert(walletTransaction)
      .values({
        walletId: current.id,
        type: 'swap_out',
        amount: fromAmount,
        currency: balanceKey(fromCurrency),
        status: 'processing',
        direction: 'debit',
        rail: railFor(fromCurrency, deps.platformConfig?.wallet?.cryptoCurrencies),
        idempotencyKey,
        metadata: JSON.stringify({ toCurrency: balanceKey(toCurrency), quoteId }),
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted) {
      const winner = findOneOrThrow(
        await findSwapRowsByIdempotencyKey(txn, current.id, idempotencyKey),
        new IdempotencyKeyReuseError(),
      );
      assertSwapReplayMatches(winner, fromAmount, fromCurrency);
      return { row: winner, replayed: true };
    }

    const [debited] = await debitWalletBalance(txn, current.id, fromCurrency, fromAmount);
    if (!debited) {
      throw new InsufficientBalanceError(
        await readWalletBalance(txn, current.id, fromCurrency),
        fromAmount,
      );
    }
    await stampBalanceAfter(txn, inserted.id, debited.amount);
    await deps.bonusFundLocks?.onOutflow(txn, {
      userId,
      currency: balanceKey(fromCurrency),
      amount: fromAmount,
      balanceAfter: debited.amount,
      outflow: 'swap',
    });

    return { row: inserted, replayed: false };
  });

  if (replayed) {
    return toResult(row);
  }

  let execution;
  try {
    execution = await deps.adapter.execute({
      userId,
      quoteId,
      fromCurrency,
      toCurrency,
      fromAmount,
      idempotencyKey: row.id,
    });
  } catch (err) {
    await refundSwap(deps, row);
    throw err;
  }

  if (execution.status === 'failed') {
    await refundSwap(deps, row, execution.externalId);
    return { transactionId: row.id, status: 'failed', toAmount: null };
  }

  if (execution.status === 'processing') {
    await deps.drizzle.db
      .update(walletTransaction)
      .set({ providerRefId: execution.externalId })
      .where(eq(walletTransaction.id, row.id));
    return { transactionId: row.id, status: 'processing', toAmount: null };
  }

  return settleSwap(deps, row, execution.externalId, execution.toAmount);
}

function toResult(row: WalletTransaction): SwapResult {
  return { transactionId: row.id, status: row.status, toAmount: null };
}

function assertSwapReplayMatches(
  existing: WalletTransaction,
  fromAmount: string,
  fromCurrency: string,
): void {
  if (
    existing.type !== 'swap_out' ||
    !moneyEquals(existing.amount, fromAmount) ||
    existing.currency !== balanceKey(fromCurrency)
  ) {
    throw new IdempotencyKeyReuseError();
  }
}

async function findSwapByIdempotencyKey(
  txn: DrizzleTx,
  walletId: Wallet['id'],
  idempotencyKey: NonNullable<WalletTransaction['idempotencyKey']>,
): Promise<WalletTransaction | undefined> {
  const [row] = await findSwapRowsByIdempotencyKey(txn, walletId, idempotencyKey);
  return row;
}

function findSwapRowsByIdempotencyKey(
  txn: DrizzleTx,
  walletId: Wallet['id'],
  idempotencyKey: NonNullable<WalletTransaction['idempotencyKey']>,
) {
  return txn
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.walletId, walletId),
        eq(walletTransaction.idempotencyKey, idempotencyKey),
      ),
    );
}
