import type { User } from '@openora/core/contracts';
import { type AdminCaller, findOneOrThrow } from '@openora/core/server';
import type { SportsbookRestriction } from '../../contract/index.js';
import { sportsbookPlayerRestriction } from '../../schema/index.js';
import { changeRestriction } from './change-restriction.js';
import { SportsbookRestrictionNotFoundError } from './restriction.errors.js';
import type { RestrictionDeps } from './restriction.types.js';

export async function restrictSportsbookPlayer(
  deps: RestrictionDeps,
  userId: User['id'],
  reason: string,
  actor: AdminCaller,
): Promise<SportsbookRestriction> {
  return changeRestriction(deps, { userId, changeReason: reason, actor }, async (tx, current) => {
    if (current?.reason === reason) {
      return current;
    }
    const rows = await tx
      .insert(sportsbookPlayerRestriction)
      .values({ userId, reason, restrictedBy: actor.userId })
      .onConflictDoUpdate({
        target: sportsbookPlayerRestriction.userId,
        set: { reason, restrictedBy: actor.userId },
      })
      .returning();
    return findOneOrThrow(rows, new SportsbookRestrictionNotFoundError(userId));
  });
}
