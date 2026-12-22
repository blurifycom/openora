import * as z from 'zod';
import { eq, and } from 'drizzle-orm';
import type { SwapWebhookEvent, SwapExecution, User } from '@openora/core/contracts';
import { isPositiveMoney, type DrizzleTx } from '@openora/core/server';
import {
  walletTransaction,
  type WalletTransaction,
  type Wallet,
  wallet,
} from '../../schema/index.js';
import { balanceKey } from '../shared/balance-key.js';
import { creditWalletBalance } from '../shared/credit-wallet-balance.js';
import { railFor } from '../shared/payment-adapter-for.js';
import { WalletNotFoundError } from '../shared/shared.errors.js';
import { addCredit } from '../turnover/add-requirement.js';
import { recordHoldRefund } from '../withdrawal-approval/finalize-failed-withdrawal.js';
import { type SwapDeps, swapLogger, type SwapResult } from './deps.js';
import { SwapFillAmountMissingError } from './swap.errors.js';

const SwapLegMetadataSchema = z.object({
  toCurrency: z.string(),
  quoteId: z.string().optional(),
});

export async function reconcileSwapStatus(deps: SwapDeps, event: SwapWebhookEvent): Promise<void> {
  const [row] = await deps.drizzle.db
    .select()
    .from(walletTransaction)
    .where(eq(walletTransaction.providerRefId, event.externalId));
  if (!row || row.type !== 'swap_out') {
    swapLogger.warn(
      { externalId: event.externalId },
      'swap webhook: no matching swap for externalId',
    );
    return;
  }
  if (row.status !== 'processing') {
    return;
  }
  if (event.status === 'completed') {
    await settleSwap(deps, row, event.externalId, event.toAmount);
    return;
  }
  if (event.status === 'failed') {
    await refundSwap(deps, row, event.externalId);
  }
}

export async function settleSwap(
  deps: SwapDeps,
  out: WalletTransaction,
  externalId: SwapExecution['externalId'],
  toAmount: string | undefined,
): Promise<SwapResult> {
  if (toAmount === undefined || !isPositiveMoney(toAmount)) {
    await deps.audit.record({
      actorType: 'system',
      action: 'wallet.swap.fill_rejected',
      resourceType: 'wallet_transaction',
      resourceId: out.id,
      after: { externalId, toAmount: toAmount ?? null },
    });
    throw new SwapFillAmountMissingError(externalId);
  }
  const toCurrency = toCurrencyOf(out);

  await deps.drizzle.db.transaction(async (txn) => {
    const userId = await userIdForSwapWallet(txn, out.walletId);
    const flipped = await txn
      .update(walletTransaction)
      .set({ status: 'completed', providerRefId: externalId })
      .where(and(eq(walletTransaction.id, out.id), eq(walletTransaction.status, 'processing')))
      .returning({ id: walletTransaction.id });
    if (flipped.length === 0) {
      return;
    }

    const [credited] = await creditWalletBalance(txn, out.walletId, toCurrency, toAmount);
    const [inLeg] = await txn
      .insert(walletTransaction)
      .values({
        walletId: out.walletId,
        type: 'swap_in',
        amount: toAmount,
        currency: balanceKey(toCurrency),
        balanceAfter: credited?.amount,
        status: 'completed',
        direction: 'credit',
        rail: railFor(toCurrency, deps.platformConfig?.wallet?.cryptoCurrencies),
        metadata: JSON.stringify({ swapTransactionId: out.id, externalId }),
      })
      .returning({ id: walletTransaction.id });
    if (!inLeg) {
      throw new Error(`wallet swap: in-leg of ${out.id} was not written`);
    }
    if (deps.turnover) {
      await addCredit(deps.turnover, txn, {
        userId,
        kind: 'swap_in',
        sourceRef: inLeg.id,
        currency: balanceKey(toCurrency),
        amount: toAmount,
      });
    }
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: 'wallet.swap.completed',
      resourceType: 'wallet_transaction',
      resourceId: out.id,
      after: {
        userId,
        fromCurrency: out.currency,
        fromAmount: out.amount,
        toCurrency: balanceKey(toCurrency),
        toAmount,
        externalId,
      },
    });
    await deps.events.emitInTransaction(txn, 'wallet.swap.completed', {
      userId,
      transactionId: out.id,
      fromCurrency: out.currency,
      fromAmount: out.amount,
      toCurrency: balanceKey(toCurrency),
      toAmount,
    });
  });

  return { transactionId: out.id, status: 'completed', toAmount };
}

export async function refundSwap(
  deps: SwapDeps,
  out: WalletTransaction,
  externalId?: SwapExecution['externalId'],
): Promise<void> {
  await deps.drizzle.db.transaction(async (txn) => {
    const userId = await userIdForSwapWallet(txn, out.walletId);
    const flipped = await txn
      .update(walletTransaction)
      .set({ status: 'failed', ...(externalId ? { providerRefId: externalId } : {}) })
      .where(and(eq(walletTransaction.id, out.id), eq(walletTransaction.status, 'processing')))
      .returning({ id: walletTransaction.id });
    if (flipped.length === 0) {
      return;
    }
    await recordHoldRefund(txn, out);
    await deps.audit.recordInTransaction(txn, {
      actorType: 'system',
      action: 'wallet.swap.refunded',
      resourceType: 'wallet_transaction',
      resourceId: out.id,
      after: {
        userId,
        currency: out.currency,
        amount: out.amount,
        externalId: externalId ?? null,
      },
    });
  });
}

function toCurrencyOf(out: WalletTransaction): string {
  const parsed = SwapLegMetadataSchema.safeParse(
    out.metadata ? (JSON.parse(out.metadata) as unknown) : null,
  );
  if (!parsed.success) {
    throw new Error(`wallet swap: transaction ${out.id} has no target currency recorded`);
  }
  return parsed.data.toCurrency;
}

async function userIdForSwapWallet(txn: DrizzleTx, walletId: Wallet['id']): Promise<User['id']> {
  const [row] = await txn
    .select({ userId: wallet.userId })
    .from(wallet)
    .where(eq(wallet.id, walletId))
    .for('update');
  if (!row) {
    throw new WalletNotFoundError(walletId);
  }
  return row.userId;
}
