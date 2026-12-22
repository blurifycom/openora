import { type AdminGuard } from '@openora/core/server';
import { mapErrors } from '@openora/core/server';
import { SportsbookPlayerNotFoundError } from '../service/shared/shared.errors.js';
import { readRestriction } from '../service/restriction/read-restriction.js';
import { restrictSportsbookPlayer } from '../service/restriction/restrict-sportsbook-player.js';
import { liftSportsbookRestriction } from '../service/restriction/lift-sportsbook-restriction.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function restrictionRouter(
  os: SportsbookOs,
  { restrictions }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    getRestriction: os.getRestriction.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      return mapErrors({ NOT_FOUND: SportsbookPlayerNotFoundError }, () =>
        readRestriction(restrictions, input.userId),
      );
    }),

    restrictPlayer: os.restrictPlayer.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'suspend');
      return mapErrors({ NOT_FOUND: SportsbookPlayerNotFoundError }, () =>
        restrictSportsbookPlayer(restrictions, input.userId, input.reason, actor),
      );
    }),

    liftRestriction: os.liftRestriction.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'suspend');
      return mapErrors({ NOT_FOUND: SportsbookPlayerNotFoundError }, () =>
        liftSportsbookRestriction(restrictions, input.userId, input.reason, actor),
      );
    }),
  };
}
