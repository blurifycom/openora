import {
  IDENTITY_READER,
  PLAYER_ACTIVITY_TRACKER,
  REALTIME_TRANSPORT,
  SESSION_LIMIT_CLOCK,
  type DomainEventPayload,
  type RealtimeTransport,
  type SessionCommands,
} from '@openora/core/contracts';
import {
  optionalPort,
  DRIZZLE,
  EVENT_BUS,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import { revokeAllSessions } from '../service/session/revoke-all-sessions.js';
import {
  sessionEventsChannel,
  type SessionEventsPush,
} from '../service/session/session-events-channel.js';
import { SessionIdleService, stampSessionSeen } from '../service/session/session-idle.service.js';
import { makeSessionDeps, type IdentityContainer } from './shared.js';

type IdentityPluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

export function makeSessionIdlePolicy(c: IdentityContainer) {
  return new SessionIdleService({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    identityReader: c.get(IDENTITY_READER),
    sessionLimitClock: optionalPort(c, SESSION_LIMIT_CLOCK),
  });
}

export function makeSessionCommands(c: IdentityContainer): SessionCommands {
  const sessions = makeSessionDeps(c);
  return { revokeAll: (userId, actorId) => revokeAllSessions(sessions, userId, actorId) };
}

export function wireSessionEvents(ctx: IdentityPluginContext) {
  let realtime: RealtimeTransport | null = null;
  let seenOwner: ((seen: DomainEventPayload<'identity.session.seen'>) => Promise<void>) | null =
    null;
  const push = (userId: string, event: SessionEventsPush) =>
    realtime?.publish<SessionEventsPush>(sessionEventsChannel(userId), event);

  ctx.events.on('identity.session.seen', async (seen) => {
    if (!seenOwner) {
      throw new Error('identity: a session presence arrived before its router was built');
    }
    await seenOwner(seen);
  });
  ctx.events.on('identity.sessions.revoked_all', ({ userId, exceptSessionId }) =>
    push(userId, { type: 'revoked-all', ...(exceptSessionId ? { exceptSessionId } : {}) }),
  );
  ctx.events.on('identity.session.revoked', ({ userId, sessionId }) =>
    push(userId, { type: 'session-revoked', sessionId }),
  );
  ctx.events.on('identity.user.unlocked', ({ userId }) => push(userId, { type: 'unlocked' }));

  return {
    mountPresence(c: IdentityContainer) {
      seenOwner = async (seen) => {
        await stampSessionSeen(c.get(DRIZZLE).db, seen);
        if (c.has(PLAYER_ACTIVITY_TRACKER)) {
          await c.get(PLAYER_ACTIVITY_TRACKER).touchLastSeen(seen.userId);
        }
      };
    },
    bindRealtime(c: IdentityContainer) {
      realtime = c.get(REALTIME_TRANSPORT);
      return realtime;
    },
  };
}
