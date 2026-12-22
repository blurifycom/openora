import { eq, and, ne } from 'drizzle-orm';
import {
  type OnRampWebhookEvent,
  OnRampWebhookEventSchema,
  UuidSchema,
} from '@openora/core/contracts';
import { walletOnRampOrder, type WalletOnRampOrder } from '../../schema/index.js';
import { type OnRampDeps, onRampLogger } from './deps.js';
import { transitionOnRampOrder } from './transition-on-ramp-order.js';

export async function recordOnRampWebhook(
  deps: OnRampDeps,
  parsed: OnRampWebhookEvent,
): Promise<void> {
  const valid = OnRampWebhookEventSchema.safeParse(parsed);
  if (!valid.success) {
    onRampLogger.warn(
      { issues: valid.error.issues },
      'on-ramp webhook event is malformed - ignored',
    );
    return;
  }
  const event = valid.data;
  const order = await findWebhookOrder(deps, event);
  if (!order) {
    onRampLogger.warn(
      { externalId: event.externalId, status: event.status },
      'on-ramp webhook for an unknown order - ignored',
    );
    return;
  }
  const mismatch = (await namesAnotherOrder(deps, order, event.externalId))
    ? 'order'
    : webhookMismatch(order, event);
  if (mismatch) {
    onRampLogger.warn(
      { purchaseId: order.id, externalId: event.externalId, mismatch },
      'on-ramp webhook disagrees with its order - ignored',
    );
    await deps.audit.record({
      actorType: 'system',
      action: 'wallet.on_ramp.webhook_mismatch',
      resourceType: 'on_ramp_order',
      resourceId: order.id,
      after: { mismatch, externalId: event.externalId, status: event.status },
    });
    return;
  }
  await transitionOnRampOrder(deps, order.id, {
    status: event.status,
    externalId: event.externalId,
    txHash: event.txHash,
    gatewayId: event.gatewayId,
    cryptoAmount: event.cryptoAmount,
  });
}

async function findWebhookOrder(deps: OnRampDeps, event: OnRampWebhookEvent) {
  const byPurchaseId = UuidSchema.safeParse(event.purchaseId).success
    ? eq(walletOnRampOrder.id, event.purchaseId ?? '')
    : undefined;
  const [order] = await deps.drizzle.db
    .select()
    .from(walletOnRampOrder)
    .where(byPurchaseId ?? eq(walletOnRampOrder.externalId, event.externalId));
  if (order || !byPurchaseId) {
    return order;
  }
  const [byExternalId] = await deps.drizzle.db
    .select()
    .from(walletOnRampOrder)
    .where(eq(walletOnRampOrder.externalId, event.externalId));
  return byExternalId;
}

async function namesAnotherOrder(
  deps: OnRampDeps,
  order: WalletOnRampOrder,
  externalId: OnRampWebhookEvent['externalId'],
): Promise<boolean> {
  if (order.externalId === externalId) {
    return false;
  }
  const [other] = await deps.drizzle.db
    .select({ id: walletOnRampOrder.id })
    .from(walletOnRampOrder)
    .where(and(eq(walletOnRampOrder.externalId, externalId), ne(walletOnRampOrder.id, order.id)))
    .limit(1);
  return other !== undefined;
}

export function webhookMismatch(
  order: WalletOnRampOrder,
  event: OnRampWebhookEvent,
): 'customer' | 'wallet' | null {
  if (event.externalCustomerId !== undefined && event.externalCustomerId !== order.userId) {
    return 'customer';
  }
  if (
    (event.walletAddress !== undefined && event.walletAddress !== order.walletAddress) ||
    (event.walletTag !== undefined && (event.walletTag || null) !== (order.walletTag || null))
  ) {
    return 'wallet';
  }
  return null;
}
