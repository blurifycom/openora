import {
  type AdminGuard,
  mapErrors,
  getUserId,
  getSessionId,
  actorFields,
  requireAdmin,
  STAFF_ALLOWED,
  STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP,
  createEventStreamGenerator,
} from '@openora/core/server';
import { SessionNotFoundError } from '../service/session/session.errors.js';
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

type SessionDeps = IdentityRouterDeps['identity']['sessions'];

export function sessionRouter(
  os: IdentityOs,
  { identity, realtime }: IdentityRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    streamSession: os.streamSession.handler(({ signal, context }) => {
      const userId = getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
      const connectionSessionId = getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
      return createEventStreamGenerator(
        (push) =>
          realtime.subscribe<SessionEventsPush>(sessionEventsChannel(userId), (event) => {
            const signalled = toStreamSignal(event, connectionSessionId);
            if (signalled) {
              push(signalled);
            }
          }),
        { signal },
      );
    }),

    sessions: {
      ...adminSessionRoutes(os, identity.sessions, adminGuard),
      ...ownSessionRoutes(os, identity.sessions),
    },
  };
}

function toStreamSignal(event: SessionEventsPush, connectionSessionId: string | undefined) {
  if (event.type === 'unlocked') {
    return { type: 'unlocked' as const };
  }
  const endsThisConnection =
    event.type === 'session-revoked'
      ? event.sessionId === connectionSessionId
      : !(event.exceptSessionId && event.exceptSessionId === connectionSessionId);
  return endsThisConnection ? { type: 'revoked' as const } : undefined;
}

function adminSessionRoutes(os: IdentityOs, sessions: SessionDeps, adminGuard: AdminGuard) {
  return {
    list: os.sessions.list
      .use(requireAdmin(adminGuard, 'sessions', 'view'))
      .handler(({ input, context }) =>
        listSessions(sessions, {
          userId: input.userId,
          currentSessionId: getSessionId(context, STAFF_ALLOWED),
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        }),
      ),
    revoke: os.sessions.revoke
      .use(requireAdmin(adminGuard, 'sessions', 'revoke'))
      .handler(({ input, context }) => {
        const { actorId, ...meta } = actorFields(context.admin);
        return mapErrors({ NOT_FOUND: SessionNotFoundError }, () =>
          revokeSession(sessions, { userId: input.userId, id: input.id, actorId, meta }),
        );
      }),
    revokeAll: os.sessions.revokeAll
      .use(requireAdmin(adminGuard, 'sessions', 'revoke'))
      .handler(({ input, context }) => {
        const { actorId, ...meta } = actorFields(context.admin);
        return revokeAllSessions(sessions, input.userId, actorId, meta);
      }),

    listAll: os.sessions.listAll
      .use(requireAdmin(adminGuard, 'sessions', 'view'))
      .use(requireAdmin(adminGuard, 'player', 'view'))
      .handler(({ input, context }) =>
        listAllActiveSessions(sessions, {
          role: input.role,
          query: input.query,
          currentSessionId: getSessionId(context, STAFF_ALLOWED),
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        }),
      ),
  };
}

function ownSessionRoutes(os: IdentityOs, sessions: SessionDeps) {
  return {
    listMine: os.sessions.listMine.handler(({ input, context }) =>
      listSessions(sessions, {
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
      return mapErrors({ NOT_FOUND: SessionNotFoundError }, () =>
        revokeOwnSession(sessions, {
          userId,
          id: input.id,
          currentSessionId: getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
          meta: context.clientMeta,
        }),
      );
    }),
  };
}
