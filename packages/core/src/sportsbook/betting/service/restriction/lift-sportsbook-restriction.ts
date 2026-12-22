import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { AdminCaller } from '@openora/core/server';
import type { SportsbookRestriction } from '../../contract/index.js';
import { sportsbookPlayerRestriction } from '../../schema/index.js';
import { changeRestriction } from './change-restriction.js';
import type { RestrictionDeps } from './restriction.types.js';

export async function liftSportsbookRestriction(
  deps: RestrictionDeps,
  userId: User['id'],
  reason: string,
  actor: AdminCaller,
): Promise<SportsbookRestriction> {
  return changeRestriction(deps, { userId, changeReason: reason, actor }, async (tx) => {
    await tx
      .delete(sportsbookPlayerRestriction)
      .where(eq(sportsbookPlayerRestriction.userId, userId));
    return undefined;
  });
}
