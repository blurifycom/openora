import { getUserId, mapErrors } from '@openora/core/server';
import { LedgerProjectionStaleError } from '@openora/core/contracts';
import { SportsbookPlayerBlockedError } from '../service/session/session.errors.js';
import { getAvailability } from '../service/session/get-availability.js';
import { issueSportsbookSession } from '../service/session/issue-sportsbook-session.js';
import { revokeOwnSportsbookSession } from '../service/session/revoke-own-sportsbook-session.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function sportsbookSessionRouter(os: SportsbookOs, { sessions }: SportsbookRouterDeps) {
  return {
    availability: os.availability.handler(({ context }) =>
      getAvailability(sessions, context.clientMeta.ip),
    ),

    issueSession: os.issueSession.handler(({ input, context }) =>
      mapErrors(
        {
          FORBIDDEN: SportsbookPlayerBlockedError,
          SERVICE_UNAVAILABLE: LedgerProjectionStaleError,
        },
        () => issueSportsbookSession(sessions, getUserId(context), input, context.clientMeta.ip),
      ),
    ),

    revokeSession: os.revokeSession.handler(async ({ input, context }) => ({
      revoked: (await revokeOwnSportsbookSession(sessions, getUserId(context), input)).length,
    })),
  };
}
