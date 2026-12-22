import { and, eq, isNull } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { StreakForfeitReason } from '../../contract/index.js';
import { promoStreakMilestoneGrant } from '../../schema/index.js';
import type { StreakPayoutDeps } from '../shared/deps.js';
import type { StreakForfeitActor } from './streak.types.js';

export async function forfeitUnclaimedStreakGrants(
  deps: StreakPayoutDeps,
  {
    userId,
    reason,
    actor,
  }: {
    userId: Uuid;
    reason: StreakForfeitReason;
    actor: StreakForfeitActor;
  },
): Promise<number> {
  return deps.drizzle.db.transaction(async (tx) => {
    const forfeited = await tx
      .update(promoStreakMilestoneGrant)
      .set({ settledAt: new Date(), outcome: 'restricted' })
      .where(
        and(
          eq(promoStreakMilestoneGrant.userId, userId),
          isNull(promoStreakMilestoneGrant.settledAt),
        ),
      )
      .returning({
        id: promoStreakMilestoneGrant.id,
        day: promoStreakMilestoneGrant.day,
        reachedAt: promoStreakMilestoneGrant.reachedAt,
      });
    await deps.audit.recordManyInTransaction(
      tx,
      forfeited.map((row) => ({
        ...(actor === null
          ? { actorType: 'system' as const }
          : {
              actorType: actor.isAdmin ? ('admin' as const) : ('player' as const),
              actorId: actor.id,
            }),
        action: 'promo.streak.milestone.forfeited',
        resourceType: 'promo_streak_milestone_grant',
        resourceId: row.id,
        before: { settledAt: null, outcome: null },
        after: {
          userId,
          day: row.day,
          reachedAt: row.reachedAt.toISOString(),
          outcome: 'restricted',
          reason,
        },
      })),
    );
    return forfeited.length;
  });
}
