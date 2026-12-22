import {
  type AdminGuard,
  mapErrors,
  getUserId,
  getSessionId,
  STAFF_ALLOWED,
  STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP,
  createEventStreamGenerator,
} from '@openora/core/server';
import {
  SessionNotFoundError,
  CurrentSessionRevokeError,
} from '../service/session/session.errors.js';
import { listSessions } from '../service/session/list-sessions.js';
import { revokeSession } from '../service/session/revoke-session.js';
import { revokeAllSessions } from '../service/session/revoke-all-sessions.js';
import { revokeOwnSession } from '../service/session/revoke-own-session.js';
import { listAllActiveSessions } from '../service/session/list-all-active-sessions.js';
import {
  sessionEventsChannel,
  type SessionEventsPush,
} from '../service/session/session-events-channel.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function sessionRouter(
  os: IdentityOs,
  { sessions: sessionSvc, realtime }: IdentityRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    streamSession: os.streamSession.handler(({ signal, context }) => {
      const userId = getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
      const connectionSessionId = getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
      return createEventStreamGenerator(
        (push) =>
          realtime.subscribe<SessionEventsPush>(sessionEventsChannel(userId), (event) => {
            if (event.type === 'unlocked') {
              push({ type: 'unlocked' });
              return;
            }
            if (event.type === 'session-revoked') {
              if (event.sessionId === connectionSessionId) {
                push({ type: 'revoked' });
              }
              return;
            }
            if (event.exceptSessionId && event.exceptSessionId === connectionSessionId) {
              return;
            }
            push({ type: 'revoked' });
          }),
        { signal },
      );
    }),

    sessions: {
      list: os.sessions.list.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'sessions', 'view');
        return listSessions(sessionSvc, {
          userId: input.userId,
          currentSessionId: getSessionId(context, STAFF_ALLOWED),
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        });
      }),
      revoke: os.sessions.revoke.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'sessions', 'revoke');
        return mapErrors({ NOT_FOUND: SessionNotFoundError }, () =>
          revokeSession(sessionSvc, input.userId, input.id, caller.userId, {
            ip: caller.ip,
            userAgent: caller.userAgent,
          }),
        );
      }),
      revokeAll: os.sessions.revokeAll.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'sessions', 'revoke');
        return revokeAllSessions(sessionSvc, input.userId, caller.userId, {
          ip: caller.ip,
          userAgent: caller.userAgent,
        });
      }),

      listMine: os.sessions.listMine.handler(({ input, context }) =>
        listSessions(sessionSvc, {
          userId: getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
          currentSessionId: getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
          activeOnly: true,
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        }),
      ),

      revokeMine: os.sessions.revokeMine.handler(({ input, context }) => {
        const userId = getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
        return mapErrors(
          { NOT_FOUND: SessionNotFoundError, CONFLICT: CurrentSessionRevokeError },
          () =>
            revokeOwnSession(
              sessionSvc,
              userId,
              input.id,
              getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
              context.clientMeta,
            ),
        );
      }),

      listAll: os.sessions.listAll.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'sessions', 'view');
        await adminGuard.assert(context, 'player', 'view');
        return listAllActiveSessions(sessionSvc, {
          role: input.role,
          query: input.query,
          currentSessionId: getSessionId(context, STAFF_ALLOWED),
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        });
      }),
    },
  };
}
