import { eq, and } from 'drizzle-orm';
import type { BonusForfeitReason, Uuid, ClientMeta } from '@openora/core/contracts';
import { type PromoGrant, promoGrant } from '../../schema/index.js';
import type { GrantLifecycleDeps } from '../shared/deps.js';
import { type ClosedGrant, closeGrant } from './close-grant.js';
import {
  GrantNotFoundError,
  GrantNotForfeitableError,
  PlayerForfeitNotAllowedError,
} from './grant.errors.js';

const PLAYER_FORFEIT_NOTE = 'Forfeited by the player';

export async function forfeitGrant(
  deps: GrantLifecycleDeps,
  {
    grantId,
    reason,
    actor,
    note,
    meta,
  }: {
    grantId: PromoGrant['id'];
    reason: BonusForfeitReason;
    actor?: { id: Uuid; isAdmin: boolean } | undefined;
    note: string;
    meta?: ClientMeta | undefined;
  },
): Promise<ClosedGrant> {
  const [exists] = await deps.drizzle.db
    .select({ status: promoGrant.status, userId: promoGrant.userId })
    .from(promoGrant)
    .where(eq(promoGrant.id, grantId));
  if (!exists) {
    await recordForfeitRefusal(deps, {
      grantId,
      userId: null,
      actor,
      note,
      status: 'not_found',
      meta,
    });
    throw new GrantNotFoundError(grantId);
  }

  const closed = await deps.drizzle.db.transaction((tx) =>
    closeGrant(deps, tx, grantId, {
      status: 'forfeited',
      action: 'promo.bonus.forfeited',
      reason,
      ...(actor === undefined ? {} : { actor }),
      note,
      ...(meta === undefined ? {} : { meta }),
    }),
  );
  if (!closed) {
    const [current] = await deps.drizzle.db
      .select({ status: promoGrant.status })
      .from(promoGrant)
      .where(eq(promoGrant.id, grantId));
    await recordForfeitRefusal(deps, {
      grantId,
      userId: exists.userId,
      actor,
      note,
      status: current?.status ?? exists.status,
      meta,
    });
    throw new GrantNotForfeitableError();
  }
  return closed;
}

export async function forfeitGrantByPlayer(
  deps: GrantLifecycleDeps,
  {
    userId,
    grantId,
    meta,
  }: {
    userId: Uuid;
    grantId: PromoGrant['id'];
    meta?: ClientMeta | undefined;
  },
): Promise<ClosedGrant> {
  const actor = { id: userId, isAdmin: false };
  const [owned] = await deps.drizzle.db
    .select({ terms: promoGrant.terms })
    .from(promoGrant)
    .where(and(eq(promoGrant.id, grantId), eq(promoGrant.userId, userId)));
  if (!owned) {
    await recordForfeitRefusal(deps, {
      grantId,
      userId: null,
      actor,
      note: PLAYER_FORFEIT_NOTE,
      status: 'not_found',
      meta,
    });
    throw new GrantNotFoundError(grantId);
  }
  if (owned.terms.allowPlayerForfeit !== true) {
    await recordForfeitRefusal(deps, {
      grantId,
      userId,
      actor,
      note: PLAYER_FORFEIT_NOTE,
      status: 'not_allowed',
      meta,
    });
    throw new PlayerForfeitNotAllowedError();
  }
  return forfeitGrant(deps, {
    grantId,
    reason: 'player_opt_out',
    actor,
    note: PLAYER_FORFEIT_NOTE,
    meta,
  });
}

async function recordForfeitRefusal(
  deps: GrantLifecycleDeps,
  {
    grantId,
    userId,
    actor,
    note,
    status,
    meta,
  }: {
    grantId: PromoGrant['id'];
    userId: Uuid | null;
    actor: { id: Uuid; isAdmin: boolean } | undefined;
    note: string;
    status: string;
    meta: ClientMeta | undefined;
  },
): Promise<void> {
  await deps.audit.record({
    ...(actor === undefined
      ? { actorType: 'system' as const }
      : {
          actorId: actor.id,
          actorType: actor.isAdmin ? ('admin' as const) : ('player' as const),
        }),
    action: 'promo.bonus.forfeit_refused',
    resourceType: 'promo_grant',
    resourceId: grantId,
    after: { ...(userId === null ? {} : { userId }), status, note },
    ...meta,
  });
}
