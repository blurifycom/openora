import { eq } from 'drizzle-orm';
import type { OnRampStatus, OnRampWebhookEvent } from '@openora/core/contracts';
import { type WalletOnRampOrder, walletOnRampOrder } from '../../schema/index.js';
import { type OnRampDeps, onRampLogger } from './deps.js';
import { OnRampOrderNotFoundError } from './on-ramp.errors.js';

const DELIVERY_DETAILS = ['txHash', 'gatewayId', 'cryptoAmount'] as const;

const NEXT_STATUSES: Record<OnRampStatus, readonly OnRampStatus[]> = {
  pending: ['processing', 'completed', 'failed', 'cancelled', 'expired'],
  processing: ['completed', 'failed', 'cancelled', 'expired', 'refunded'],
  completed: ['refunded'],
  failed: [],
  cancelled: [],
  expired: [],
  refunded: [],
};

export async function transitionOnRampOrder(
  deps: OnRampDeps,
  purchaseId: WalletOnRampOrder['id'],
  next: Pick<OnRampWebhookEvent, 'status' | 'externalId' | 'txHash' | 'gatewayId' | 'cryptoAmount'>,
): Promise<OnRampStatus> {
  const result = await deps.drizzle.db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(walletOnRampOrder)
      .where(eq(walletOnRampOrder.id, purchaseId))
      .for('update');
    if (!locked) {
      throw new OnRampOrderNotFoundError(purchaseId);
    }
    const moves = NEXT_STATUSES[locked.status].includes(next.status);
    if (!moves && next.status !== locked.status) {
      onRampLogger.warn(
        { purchaseId, from: locked.status, to: next.status },
        'on-ramp status change out of order - ignored',
      );
      return { status: locked.status, written: false };
    }
    if (!moves && !fillsDeliveryDetails(locked, next)) {
      onRampLogger.info(
        { purchaseId, status: locked.status },
        'on-ramp status redelivered - ignored',
      );
      return { status: locked.status, written: false };
    }
    const pick = <K extends (typeof DELIVERY_DETAILS)[number]>(detail: K) =>
      moves ? (next[detail] ?? locked[detail]) : (locked[detail] ?? next[detail]);
    const [updated] = await tx
      .update(walletOnRampOrder)
      .set({
        status: next.status,
        txHash: pick('txHash'),
        gatewayId: pick('gatewayId'),
        cryptoAmount: pick('cryptoAmount'),
      })
      .where(eq(walletOnRampOrder.id, purchaseId))
      .returning();
    if (!updated) {
      throw new OnRampOrderNotFoundError(purchaseId);
    }
    await deps.audit.recordInTransaction(tx, {
      actorType: 'system',
      action: moves ? 'wallet.on_ramp.status_changed' : 'wallet.on_ramp.order_updated',
      resourceType: 'on_ramp_order',
      resourceId: purchaseId,
      before: {
        status: locked.status,
        txHash: locked.txHash,
        gatewayId: locked.gatewayId,
        cryptoAmount: locked.cryptoAmount,
      },
      after: {
        userId: updated.userId,
        externalId: next.externalId,
        from: locked.status,
        to: updated.status,
        txHash: updated.txHash,
        gatewayId: updated.gatewayId,
        cryptoAmount: updated.cryptoAmount,
      },
    });
    return { status: updated.status, written: true };
  });
  if (result.written) {
    await deps.cache?.delete(statusCacheKey(purchaseId));
  }
  return result.status;
}

export function fillsDeliveryDetails(
  order: WalletOnRampOrder,
  next: Pick<OnRampWebhookEvent, (typeof DELIVERY_DETAILS)[number]>,
): boolean {
  return DELIVERY_DETAILS.some((detail) => order[detail] === null && next[detail] !== undefined);
}

export const statusCacheKey = (purchaseId: WalletOnRampOrder['id']) =>
  `wallet:on-ramp:status:${purchaseId}`;
