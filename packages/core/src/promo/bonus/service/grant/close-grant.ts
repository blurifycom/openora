import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Uuid, BonusForfeitReason, ClientMeta } from '@openora/core/contracts';
import { type DrizzleTx, MONEY_ZERO, moneyCompare } from '@openora/core/server';
import { type PromoGrant, promoGrant, promoGrantEntry } from '../../schema/index.js';
import type { GrantLifecycleDeps } from '../shared/deps.js';

export const LIVE_STATUSES = ['pending', 'active'] as const;

export type ClosedGrant = {
  grantId: PromoGrant['id'];
  userId: Uuid;
  currency: string;
  forfeitedAmount: string;
  actorId: Uuid | null;
};

export async function closeGrant(
  deps: GrantLifecycleDeps,
  tx: DrizzleTx,
  grantId: PromoGrant['id'],
  outcome: {
    status: 'expired' | 'forfeited';
    action: 'promo.bonus.expired' | 'promo.bonus.forfeited';
    reason?: BonusForfeitReason;
    actor?: { id: Uuid; isAdmin: boolean };
    note?: string;
    meta?: ClientMeta;
  },
): Promise<ClosedGrant | null> {
  const [locked] = await tx
    .select({
      status: promoGrant.status,
      bonusBalance: promoGrant.bonusBalance,
      wageringProgress: promoGrant.wageringProgress,
    })
    .from(promoGrant)
    .where(and(eq(promoGrant.id, grantId), inArray(promoGrant.status, LIVE_STATUSES)))
    .for('update');
  if (!locked) {
    return null;
  }

  const [claimed] = await tx
    .update(promoGrant)
    .set({
      status: outcome.status,
      closedAt: sql`now()`,
      bonusBalance: MONEY_ZERO,
      wageringProgress: MONEY_ZERO,
      linkedCash: MONEY_ZERO,
      unlinkedCash: MONEY_ZERO,
      ...(outcome.reason === undefined ? {} : { forfeitReason: outcome.reason }),
      ...(outcome.actor === undefined ? {} : { forfeitedBy: outcome.actor.id }),
      ...(outcome.note === undefined ? {} : { forfeitNote: outcome.note }),
    })
    .where(and(eq(promoGrant.id, grantId), inArray(promoGrant.status, LIVE_STATUSES)))
    .returning({
      userId: promoGrant.userId,
      currency: promoGrant.currency,
      grantedAmount: promoGrant.grantedAmount,
    });
  if (!claimed) {
    return null;
  }

  const forfeitedAmount = locked.bonusBalance;

  if (moneyCompare(forfeitedAmount, MONEY_ZERO) > 0) {
    await tx.insert(promoGrantEntry).values({
      grantId,
      userId: claimed.userId,
      currency: claimed.currency,
      type: outcome.status === 'expired' ? 'expire' : 'forfeit',
      bonusAmount: `-${forfeitedAmount}`,
      balanceAfter: MONEY_ZERO,
    });
  }

  await deps.audit.recordInTransaction(tx, {
    ...(outcome.actor === undefined
      ? { actorType: 'system' as const }
      : {
          actorType: outcome.actor.isAdmin ? ('admin' as const) : ('player' as const),
          actorId: outcome.actor.id,
        }),
    action: outcome.action,
    resourceType: 'promo_grant',
    resourceId: grantId,
    before: {
      status: locked.status,
      bonusBalance: forfeitedAmount,
      wageringProgress: locked.wageringProgress,
    },
    after: {
      userId: claimed.userId,
      status: outcome.status,
      bonusBalance: MONEY_ZERO,
      forfeitedAmount,
      wageringProgress: MONEY_ZERO,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
      ...(outcome.note === undefined ? {} : { note: outcome.note }),
    },
    ...outcome.meta,
  });

  const closed: ClosedGrant = {
    grantId,
    userId: claimed.userId,
    currency: claimed.currency,
    forfeitedAmount,
    actorId: outcome.actor?.isAdmin ? outcome.actor.id : null,
  };
  const { actorId, ...announced } = closed;
  if (outcome.reason === undefined) {
    await deps.events.emitInTransaction(tx, 'promo.bonus.expired', announced);
  } else {
    await deps.events.emitInTransaction(tx, 'promo.bonus.forfeited', {
      ...announced,
      reason: outcome.reason,
      actorId,
    });
  }
  return closed;
}
