import { getUserId, mapErrors } from '@openora/core/server';
import { LedgerProjectionStaleError } from '@openora/core/contracts';
import {
  SportsbookCurrencyNotOfferedError,
  SportsbookGeoRestrictedError,
  SportsbookPlayerBlockedError,
  SportsbookProviderUnavailableError,
  SportsbookUnavailableError,
} from '../service/session/session.errors.js';
import { getAvailability } from '../service/session/get-availability.js';
import { issueSportsbookSession } from '../service/session/issue-sportsbook-session.js';
import { revokeOwnSession } from '../service/session/revoke-own-session.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function sessionRouter(os: SportsbookOs, { sessions }: SportsbookRouterDeps) {
  return {
    availability: os.availability.handler(({ context }) =>
      getAvailability(sessions, context.clientMeta.ip),
    ),

    issueSession: os.issueSession.handler(({ input, context }) =>
      mapErrors(
        {
          BAD_REQUEST: SportsbookCurrencyNotOfferedError,
          FORBIDDEN: [SportsbookGeoRestrictedError, SportsbookPlayerBlockedError],
          SERVICE_UNAVAILABLE: [
            SportsbookUnavailableError,
            SportsbookProviderUnavailableError,
            LedgerProjectionStaleError,
          ],
        },
        () => issueSportsbookSession(sessions, getUserId(context), input, context.clientMeta.ip),
      ),
    ),

    revokeSession: os.revokeSession.handler(async ({ input, context }) => ({
      revoked: (await revokeOwnSession(sessions, getUserId(context), input)).length,
    })),
  };
}
