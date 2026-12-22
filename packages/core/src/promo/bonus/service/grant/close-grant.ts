import { LIVE_STATUSES } from '../shared/is-live-grant-in.js';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Uuid, BonusForfeitReason, ClientMeta } from '@openora/core/contracts';
import { type DrizzleTx, MONEY_ZERO, moneyCompare } from '@openora/core/server';
import { type PromoGrant, promoGrant, promoGrantEntry } from '../../schema/index.js';
import type { GrantLifecycleDeps } from '../shared/deps.js';

export type ClosedGrant = {
  grantId: PromoGrant['id'];
  userId: Uuid;
  currency: string;
  forfeitedAmount: string;
  actorId: Uuid | null;
};

type CloseOutcome = {
  status: 'expired' | 'forfeited';
  action: 'promo.bonus.expired' | 'promo.bonus.forfeited';
  reason?: BonusForfeitReason;
  actor?: { id: Uuid; isAdmin: boolean };
  note?: string;
  meta?: ClientMeta;
};

export async function closeGrant(
  deps: GrantLifecycleDeps,
  tx: DrizzleTx,
  grantId: PromoGrant['id'],
  outcome: CloseOutcome,
): Promise<ClosedGrant | null> {
  const locked = await lockLiveGrant(tx, grantId);
  if (!locked) {
    return null;
  }

  const claimed = await zeroLiveGrant(tx, grantId, outcome);
  if (!claimed) {
    return null;
  }

  const closed: ClosedGrant = {
    grantId,
    userId: claimed.userId,
    currency: claimed.currency,
    forfeitedAmount: locked.bonusBalance,
    actorId: outcome.actor?.isAdmin ? outcome.actor.id : null,
  };
  await insertForfeitedBalanceEntry(tx, closed, outcome.status);
  await recordClose(deps, tx, { closed, locked, outcome });
  await announceClose(deps, tx, closed, outcome.reason);
  return closed;
}

async function lockLiveGrant(tx: DrizzleTx, grantId: PromoGrant['id']) {
  const [locked] = await tx
    .select({
      status: promoGrant.status,
      bonusBalance: promoGrant.bonusBalance,
      wageringProgress: promoGrant.wageringProgress,
    })
    .from(promoGrant)
    .where(and(eq(promoGrant.id, grantId), inArray(promoGrant.status, LIVE_STATUSES)))
    .for('update');
  return locked;
}

async function zeroLiveGrant(tx: DrizzleTx, grantId: PromoGrant['id'], outcome: CloseOutcome) {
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
  return claimed;
}

async function insertForfeitedBalanceEntry(
  tx: DrizzleTx,
  closed: ClosedGrant,
  status: CloseOutcome['status'],
) {
  if (moneyCompare(closed.forfeitedAmount, MONEY_ZERO) <= 0) {
    return;
  }
  await tx.insert(promoGrantEntry).values({
    grantId: closed.grantId,
    userId: closed.userId,
    currency: closed.currency,
    type: status === 'expired' ? 'expire' : 'forfeit',
    bonusAmount: `-${closed.forfeitedAmount}`,
    balanceAfter: MONEY_ZERO,
  });
}

async function recordClose(
  deps: GrantLifecycleDeps,
  tx: DrizzleTx,
  {
    closed,
    locked,
    outcome,
  }: {
    closed: ClosedGrant;
    locked: Pick<PromoGrant, 'status' | 'wageringProgress'>;
    outcome: CloseOutcome;
  },
) {
  await deps.audit.recordInTransaction(tx, {
    ...(outcome.actor === undefined
      ? { actorType: 'system' as const }
      : {
          actorType: outcome.actor.isAdmin ? ('admin' as const) : ('player' as const),
          actorId: outcome.actor.id,
        }),
    action: outcome.action,
    resourceType: 'promo_grant',
    resourceId: closed.grantId,
    before: {
      status: locked.status,
      bonusBalance: closed.forfeitedAmount,
      wageringProgress: locked.wageringProgress,
    },
    after: {
      userId: closed.userId,
      status: outcome.status,
      bonusBalance: MONEY_ZERO,
      forfeitedAmount: closed.forfeitedAmount,
      wageringProgress: MONEY_ZERO,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
      ...(outcome.note === undefined ? {} : { note: outcome.note }),
    },
    ...outcome.meta,
  });
}

async function announceClose(
  deps: GrantLifecycleDeps,
  tx: DrizzleTx,
  { actorId, ...announced }: ClosedGrant,
  reason: BonusForfeitReason | undefined,
) {
  if (reason === undefined) {
    await deps.events.emitInTransaction(tx, 'promo.bonus.expired', announced);
    return;
  }
  await deps.events.emitInTransaction(tx, 'promo.bonus.forfeited', {
    ...announced,
    reason,
    actorId,
  });
}
