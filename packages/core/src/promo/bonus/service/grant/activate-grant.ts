import { and, eq, sql } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import { type PromoGrant, promoGrant } from '../../schema/index.js';
import { withGrantSlotLock, isSlotTaken } from '../shared/with-grant-slot-lock.js';
import { BonusSlotTakenError } from '../shared/shared.errors.js';
import type { GrantLifecycleDeps } from '../shared/deps.js';
import {
  GrantNotFoundError,
  GrantActivationRestrictedError,
  GrantNotActivatableError,
} from './grant.errors.js';

export async function activateGrant(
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
): Promise<PromoGrant> {
  return deps.drizzle.db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ currency: promoGrant.currency })
      .from(promoGrant)
      .where(and(eq(promoGrant.id, grantId), eq(promoGrant.userId, userId)));
    if (!owned) {
      throw new GrantNotFoundError(grantId);
    }
    if (await deps.playEligibility.isRestricted(userId, tx)) {
      throw new GrantActivationRestrictedError();
    }
    return withGrantSlotLock(tx, deps.concurrency, userId, owned.currency, async () => {
      const [grant] = await tx
        .select({
          status: promoGrant.status,
          source: promoGrant.source,
          expiresAt: promoGrant.expiresAt,
          terms: promoGrant.terms,
          inWindow: sql<boolean>`${promoGrant.expiresAt} > now()`,
        })
        .from(promoGrant)
        .where(eq(promoGrant.id, grantId))
        .for('update');
      if (!grant || grant.status !== 'pending' || !grant.inWindow) {
        throw new GrantNotActivatableError();
      }
      if (
        await isSlotTaken(tx, deps.concurrency, {
          userId,
          currency: owned.currency,
          source: grant.source,
        })
      ) {
        throw new BonusSlotTakenError();
      }
      const [activated] = await tx
        .update(promoGrant)
        .set({
          status: 'active',
          activatedAt: sql`now()`,
          expiresAt: sql`now() + make_interval(days => ${grant.terms.expiryDays})`,
        })
        .where(and(eq(promoGrant.id, grantId), eq(promoGrant.status, 'pending')))
        .returning();
      if (!activated) {
        throw new GrantNotActivatableError();
      }
      await deps.audit.recordInTransaction(tx, {
        actorType: 'player',
        actorId: userId,
        action: 'promo.bonus.activated',
        resourceType: 'promo_grant',
        resourceId: grantId,
        before: { status: grant.status, expiresAt: grant.expiresAt.toISOString() },
        after: {
          userId,
          status: activated.status,
          expiresAt: activated.expiresAt.toISOString(),
        },
        ...meta,
      });
      await deps.events.emitInTransaction(tx, 'promo.bonus.activated', {
        userId,
        grantId,
        currency: activated.currency,
        source: activated.source,
        expiresAt: activated.expiresAt.toISOString(),
      });
      return activated;
    });
  });
}
