import { requireAdmin, type AdminGuard } from '@openora/core/server';
import { liftSportsbookRestriction } from '../service/restriction/lift-sportsbook-restriction.js';
import { readRestriction } from '../service/restriction/read-restriction.js';
import { restrictSportsbookPlayer } from '../service/restriction/restrict-sportsbook-player.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function restrictionRouter(
  os: SportsbookOs,
  { restrictions }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'sportsbook', 'view');
  const canSuspend = requireAdmin(adminGuard, 'sportsbook', 'suspend');

  return {
    getRestriction: os.getRestriction
      .use(canView)
      .handler(({ input }) => readRestriction(restrictions, input.userId)),

    restrictPlayer: os.restrictPlayer
      .use(canSuspend)
      .handler(({ input, context }) =>
        restrictSportsbookPlayer(restrictions, input.userId, input.reason, context.admin),
      ),

    liftRestriction: os.liftRestriction
      .use(canSuspend)
      .handler(({ input, context }) =>
        liftSportsbookRestriction(restrictions, input.userId, input.reason, context.admin),
      ),
  };
}
