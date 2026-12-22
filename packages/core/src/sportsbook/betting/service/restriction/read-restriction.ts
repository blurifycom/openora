import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { SportsbookRestriction } from '../../contract/index.js';
import { sportsbookPlayerRestriction } from '../../schema/index.js';
import { assertSportsbookPlayer } from '../shared/assert-sportsbook-player.js';
import { toRestriction } from './restriction.mappers.js';
import type { RestrictionDeps } from './restriction.types.js';

export async function readRestriction(
  deps: RestrictionDeps,
  userId: User['id'],
): Promise<SportsbookRestriction> {
  await assertSportsbookPlayer(deps.identity, userId);
  const [row] = await deps.drizzle.db
    .select()
    .from(sportsbookPlayerRestriction)
    .where(eq(sportsbookPlayerRestriction.userId, userId));
  return toRestriction(userId, row);
}
