import { and, inArray, lte, sql, asc, eq } from 'drizzle-orm';
import {
  type Uuid,
  type BonusForfeitReason,
  type BonusForfeitHeldArgs,
  BonusForfeitNotAcknowledgedError,
} from '@openora/core/contracts';
import { type DrizzleTx, mapConcurrent } from '@openora/core/server';
import { promoGrant } from '../../schema/index.js';
import type { GrantLifecycleDeps } from '../shared/deps.js';
import { type ClosedGrant, closeGrant } from './close-grant.js';
import { LIVE_STATUSES } from '../shared/is-live-grant-in.js';

const EXPIRY_SWEEP_BATCH = 500;

export async function expireDueGrants(deps: GrantLifecycleDeps): Promise<ClosedGrant[]> {
  const due = await deps.drizzle.db
    .select({ id: promoGrant.id })
    .from(promoGrant)
    .where(and(inArray(promoGrant.status, LIVE_STATUSES), lte(promoGrant.expiresAt, sql`now()`)))
    .orderBy(asc(promoGrant.expiresAt))
    .limit(EXPIRY_SWEEP_BATCH);

  const closed = await mapConcurrent(due, 1, ({ id }) =>
    deps.drizzle.db.transaction((tx) =>
      closeGrant(deps, tx, id, { status: 'expired', action: 'promo.bonus.expired' }),
    ),
  );
  return closed.flatMap((row) => (row ? [row] : []));
}

export async function forfeitAllGrantsFor(
  deps: GrantLifecycleDeps,
  userId: Uuid,
  reason: BonusForfeitReason,
  actor?: { id: Uuid; isAdmin: boolean },
): Promise<ClosedGrant[]> {
  const live = await deps.drizzle.db
    .select({ id: promoGrant.id })
    .from(promoGrant)
    .where(and(eq(promoGrant.userId, userId), inArray(promoGrant.status, LIVE_STATUSES)))
    .orderBy(asc(promoGrant.createdAt));

  const closed = await mapConcurrent(live, 1, ({ id }) =>
    deps.drizzle.db.transaction((tx) =>
      closeGrant(deps, tx, id, {
        status: 'forfeited',
        action: 'promo.bonus.forfeited',
        reason,
        ...(actor === undefined ? {} : { actor }),
      }),
    ),
  );
  return closed.flatMap((row) => (row ? [row] : []));
}

export async function forfeitHeldGrants(
  deps: GrantLifecycleDeps,
  tx: DrizzleTx,
  { userId, reason, actor, note, meta, acknowledgedGrantIds }: BonusForfeitHeldArgs,
): Promise<ClosedGrant[]> {
  const held = await tx
    .select({ id: promoGrant.id })
    .from(promoGrant)
    .where(
      and(
        eq(promoGrant.userId, userId),
        inArray(promoGrant.status, LIVE_STATUSES),
        lte(promoGrant.createdAt, sql`now()`),
      ),
    )
    .orderBy(asc(promoGrant.createdAt));
  const unacknowledged = held
    .map(({ id }) => id)
    .filter((id) => !acknowledgedGrantIds.includes(id));
  if (unacknowledged.length > 0) {
    throw new BonusForfeitNotAcknowledgedError(unacknowledged);
  }

  const closed = await mapConcurrent(held, 1, ({ id }) =>
    closeGrant(deps, tx, id, {
      status: 'forfeited',
      action: 'promo.bonus.forfeited',
      reason,
      actor,
      note,
      ...(meta === undefined ? {} : { meta }),
    }),
  );
  return closed.flatMap((row) => (row ? [row] : []));
}
