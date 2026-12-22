import { foldAsync, walkPages } from '@openora/core/server';
import { and, isNull, or, lte, asc, inArray } from 'drizzle-orm';
import { promoStreakMilestoneGrant } from '../../schema/index.js';
import type { StreakPayoutDeps } from './streak.types.js';
import { BATCH } from '../shared/batch.js';

function expireStreakBatch(deps: StreakPayoutDeps, now: Date) {
  return deps.drizzle.db.transaction(async (tx) => {
    const due = await tx
      .select({
        id: promoStreakMilestoneGrant.id,
        userId: promoStreakMilestoneGrant.userId,
        day: promoStreakMilestoneGrant.day,
        reachedAt: promoStreakMilestoneGrant.reachedAt,
        expiresAt: promoStreakMilestoneGrant.expiresAt,
      })
      .from(promoStreakMilestoneGrant)
      .where(
        and(
          isNull(promoStreakMilestoneGrant.settledAt),
          or(
            isNull(promoStreakMilestoneGrant.expiresAt),
            lte(promoStreakMilestoneGrant.expiresAt, now),
          ),
        ),
      )
      .orderBy(asc(promoStreakMilestoneGrant.reachedAt))
      .limit(BATCH)
      .for('update', { skipLocked: true });
    await tx
      .update(promoStreakMilestoneGrant)
      .set({ settledAt: now, outcome: 'expired' })
      .where(
        inArray(
          promoStreakMilestoneGrant.id,
          due.map((row) => row.id),
        ),
      );
    await deps.audit.recordManyInTransaction(
      tx,
      due.map((row) => ({
        actorType: 'system' as const,
        action: 'promo.streak.milestone.expired',
        resourceType: 'promo_streak_milestone_grant',
        resourceId: row.id,
        before: { settledAt: null, outcome: null },
        after: {
          userId: row.userId,
          day: row.day,
          reachedAt: row.reachedAt.toISOString(),
          expiresAt: row.expiresAt?.toISOString() ?? null,
          outcome: 'expired',
        },
      })),
    );
    return due.length;
  });
}

export async function expireDueStreakGrants(deps: StreakPayoutDeps, now: Date): Promise<number> {
  const batches = walkPages({
    read: () => expireStreakBatch(deps, now),
    next: (expired) => (expired < BATCH ? null : expired),
  });
  return foldAsync(batches, { seed: 0, step: (total, expired) => total + expired });
}
