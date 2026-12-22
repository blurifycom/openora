import { and, eq } from 'drizzle-orm';
import {
  MINUTE_MS,
  type OnRampStatus,
  type User,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  OnRampStatusSchema,
} from '@openora/core/contracts';
import { assertRateLimit } from '@openora/core/server';
import type { OnRampOrder } from '../../contract/index.js';
import { type WalletOnRampOrder, walletOnRampOrder } from '../../schema/index.js';
import { type OnRampDeps, onRampLogger } from './deps.js';
import { OnRampOrderNotFoundError } from './on-ramp.errors.js';
import { transitionOnRampOrder, statusCacheKey } from './transition-on-ramp-order.js';

const ON_RAMP_STATUS_RATE_LIMIT = { limit: 30, windowMs: MINUTE_MS };

const STATUS_TTL_MS = 10 * 1000;

const OPEN_STATUSES: readonly OnRampStatus[] = ['pending', 'processing'];

export async function getOnRampOrder(
  deps: OnRampDeps,
  userId: User['id'],
  purchaseId: WalletOnRampOrder['id'],
): Promise<OnRampOrder> {
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.ON_RAMP_STATUS, userId),
    ON_RAMP_STATUS_RATE_LIMIT,
  );
  const [order] = await deps.drizzle.db
    .select()
    .from(walletOnRampOrder)
    .where(and(eq(walletOnRampOrder.id, purchaseId), eq(walletOnRampOrder.userId, userId)));
  if (!order) {
    throw new OnRampOrderNotFoundError(purchaseId);
  }
  const status = await refreshedStatus(deps, order);
  return {
    purchaseId: order.id,
    status,
    fiatAmount: order.fiatAmount,
    fiatCurrency: order.fiatCurrency,
    currency: order.currency,
    network: order.network,
  };
}

async function refreshedStatus(deps: OnRampDeps, order: WalletOnRampOrder): Promise<OnRampStatus> {
  if (!OPEN_STATUSES.includes(order.status) || order.externalId === null) {
    return order.status;
  }
  try {
    const reported = await vendorStatus(deps, order.id, order.externalId);
    if (reported === null) {
      return order.status;
    }
    return await transitionOnRampOrder(deps, order.id, {
      status: reported,
      externalId: order.externalId,
    });
  } catch (err) {
    onRampLogger.warn(
      { err, purchaseId: order.id },
      'on-ramp status refresh failed - answering stored status',
    );
    return order.status;
  }
}

async function vendorStatus(
  deps: OnRampDeps,
  purchaseId: WalletOnRampOrder['id'],
  externalId: NonNullable<WalletOnRampOrder['externalId']>,
): Promise<OnRampStatus | null> {
  const key = statusCacheKey(purchaseId);
  const cached = await deps.cache?.get<{ status: OnRampStatus | null }>(key);
  if (cached) {
    return cached.status;
  }
  const reported: unknown = await deps.adapter.getStatus(externalId);
  const parsed = OnRampStatusSchema.nullable().safeParse(reported);
  if (!parsed.success) {
    onRampLogger.warn({ purchaseId }, 'on-ramp vendor answered an unknown status - ignored');
  }
  const status = parsed.success ? parsed.data : null;
  await deps.cache?.set(key, { status }, { ttlMs: STATUS_TTL_MS });
  return status;
}
