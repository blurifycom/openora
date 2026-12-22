import { and, eq, isNull } from 'drizzle-orm';
import {
  isPlayRefused,
  type OnRampCheckout,
  type OnRampAdapter,
  OnRampCheckoutResultSchema,
  OnRampVendorUnavailableError,
} from '@openora/core/contracts';
import { withAdvisoryXactLock, moneyCompare } from '@openora/core/server';
import type { OnRampCheckoutResponse } from '../../contract/index.js';
import { walletOnRampOrder, type WalletOnRampOrder } from '../../schema/index.js';
import { getOrCreateDepositAddress } from '../deposit-address/get-or-create-deposit-address.js';
import { assertWithinRgDepositLimit } from '../deposit/assert-within-rg-deposit-limit.js';
import { depositSlotKey } from '../deposit/deposit-hold-reason.js';
import { IdempotencyKeyReuseError } from '../shared/shared.errors.js';
import { admitOnRamp } from './admit-on-ramp.js';
import { assertPurchasable, assertAboveDepositMinimum } from './assert-purchasable.js';
import { type OnRampDeps, type OnRampPurchase, onRampLogger } from './deps.js';
import { OnRampRestrictedError } from './on-ramp.errors.js';

export async function checkoutOnRamp(
  deps: OnRampDeps,
  purchase: OnRampPurchase & { idempotencyKey: string },
): Promise<OnRampCheckoutResponse> {
  const { userId, idempotencyKey } = purchase;
  const country = await admitOnRamp(deps, userId, purchase.meta);
  const replayed = await replayCheckout(deps, purchase);
  if (replayed?.checkoutUrl) {
    return { purchaseId: replayed.id, checkoutUrl: replayed.checkoutUrl };
  }
  if (replayed) {
    return openAndRecordCheckout(deps, purchase, replayed, country);
  }
  const assets = await assertPurchasable(deps, purchase, country);
  await assertAboveDepositMinimum(deps, purchase, assets, country);

  const address = await getOrCreateDepositAddress(deps.wallet, {
    userId,
    currency: purchase.currency,
    network: purchase.network,
    meta: purchase.meta,
  });
  const purchaseId = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, depositSlotKey(userId), async () => {
      if (await isPlayRefused(deps.playEligibility, userId, tx)) {
        throw new OnRampRestrictedError();
      }
      await assertWithinRgDepositLimit(deps.wallet, tx, {
        userId,
        amount: purchase.fiatAmount,
        currency: purchase.fiatCurrency,
      });
      const [order] = await tx
        .insert(walletOnRampOrder)
        .values({
          userId,
          idempotencyKey,
          fiatAmount: purchase.fiatAmount,
          fiatCurrency: purchase.fiatCurrency,
          currency: purchase.currency,
          network: purchase.network,
          walletAddress: address.address,
          walletTag: address.tag || null,
        })
        .onConflictDoNothing()
        .returning({ id: walletOnRampOrder.id });
      if (!order) {
        throw new IdempotencyKeyReuseError();
      }
      await deps.audit.recordInTransaction(tx, {
        actorType: 'player',
        actorId: userId,
        action: 'wallet.on_ramp.checkout_requested',
        resourceType: 'on_ramp_order',
        resourceId: order.id,
        after: {
          purchaseId: order.id,
          fiatAmount: purchase.fiatAmount,
          fiatCurrency: purchase.fiatCurrency,
          currency: purchase.currency,
          network: purchase.network,
          walletAddress: address.address,
          country,
          idempotencyKey,
        },
        ...purchase.meta,
      });
      return order.id;
    }),
  );
  return openAndRecordCheckout(
    deps,
    purchase,
    { id: purchaseId, walletAddress: address.address, walletTag: address.tag || null },
    country,
  );
}

async function openAndRecordCheckout(
  deps: OnRampDeps,
  purchase: OnRampPurchase & { idempotencyKey: string },
  order: Pick<WalletOnRampOrder, 'id' | 'walletAddress' | 'walletTag'>,
  country: string | null,
): Promise<OnRampCheckoutResponse> {
  const { userId, idempotencyKey } = purchase;
  const purchaseId = order.id;
  const checkout = await openCheckoutOrFail(deps, purchase, {
    userId,
    purchaseId,
    fiatCurrency: purchase.fiatCurrency,
    fiatAmount: purchase.fiatAmount,
    currency: purchase.currency,
    network: purchase.network,
    walletAddress: order.walletAddress,
    walletTag: order.walletTag ?? undefined,
    country,
    idempotencyKey: `${userId}:${idempotencyKey}`,
  });
  await deps.drizzle.db.transaction(async (tx) => {
    const [recorded] = await tx
      .update(walletOnRampOrder)
      .set({
        externalId: checkout.externalId,
        checkoutUrl: checkout.checkoutUrl,
        expiresAt: new Date(checkout.expiresAt),
      })
      .where(and(eq(walletOnRampOrder.id, purchaseId), isNull(walletOnRampOrder.checkoutUrl)))
      .returning({ id: walletOnRampOrder.id });
    if (!recorded) {
      return;
    }
    await deps.audit.recordInTransaction(tx, {
      actorType: 'player',
      actorId: userId,
      action: 'wallet.on_ramp.checkout_created',
      resourceType: 'on_ramp_order',
      resourceId: purchaseId,
      after: {
        purchaseId,
        externalId: checkout.externalId,
        fiatAmount: purchase.fiatAmount,
        fiatCurrency: purchase.fiatCurrency,
        currency: purchase.currency,
        network: purchase.network,
        walletAddress: order.walletAddress,
        country,
        expiresAt: checkout.expiresAt,
        acknowledged: true,
        idempotencyKey,
      },
      ...purchase.meta,
    });
  });
  return { purchaseId, checkoutUrl: checkout.checkoutUrl };
}

async function openCheckoutOrFail(
  deps: OnRampDeps,
  purchase: OnRampPurchase & { idempotencyKey: string },
  input: Parameters<OnRampAdapter['createCheckout']>[0],
): Promise<OnRampCheckout> {
  try {
    return await openCheckout(deps, input);
  } catch (err) {
    await failCheckout(deps, purchase, input.purchaseId, err);
    throw err;
  }
}

async function openCheckout(
  deps: OnRampDeps,
  input: Parameters<OnRampAdapter['createCheckout']>[0],
): Promise<OnRampCheckout> {
  const result = OnRampCheckoutResultSchema.safeParse(await deps.adapter.createCheckout(input));
  if (!result.success) {
    throw new OnRampVendorUnavailableError({ cause: result.error });
  }
  return result.data;
}

async function failCheckout(
  deps: OnRampDeps,
  purchase: OnRampPurchase & { idempotencyKey: string },
  purchaseId: WalletOnRampOrder['id'],
  err: unknown,
) {
  onRampLogger.warn({ err, purchaseId }, 'on-ramp checkout failed at the vendor');
  await deps.drizzle.db.transaction(async (tx) => {
    await tx
      .update(walletOnRampOrder)
      .set({ status: 'failed' })
      .where(and(eq(walletOnRampOrder.id, purchaseId), eq(walletOnRampOrder.status, 'pending')));
    await deps.audit.recordInTransaction(tx, {
      actorType: 'player',
      actorId: purchase.userId,
      action: 'wallet.on_ramp.checkout_failed',
      resourceType: 'on_ramp_order',
      resourceId: purchaseId,
      after: {
        purchaseId,
        fiatAmount: purchase.fiatAmount,
        fiatCurrency: purchase.fiatCurrency,
        currency: purchase.currency,
        network: purchase.network,
        idempotencyKey: purchase.idempotencyKey,
        error: err instanceof Error ? err.name : 'unknown',
      },
      ...purchase.meta,
    });
  });
}

async function replayCheckout(
  deps: OnRampDeps,
  purchase: OnRampPurchase & { idempotencyKey: string },
): Promise<WalletOnRampOrder | null> {
  const [order] = await deps.drizzle.db
    .select()
    .from(walletOnRampOrder)
    .where(
      and(
        eq(walletOnRampOrder.userId, purchase.userId),
        eq(walletOnRampOrder.idempotencyKey, purchase.idempotencyKey),
      ),
    );
  if (!order) {
    return null;
  }
  const samePurchase =
    order.fiatCurrency === purchase.fiatCurrency &&
    moneyCompare(order.fiatAmount, purchase.fiatAmount) === 0 &&
    order.currency === purchase.currency &&
    order.network === purchase.network;
  if (!samePurchase || (order.checkoutUrl === null && order.status !== 'pending')) {
    throw new IdempotencyKeyReuseError();
  }
  return order;
}
