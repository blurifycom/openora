import { eq, and, sql, gt } from 'drizzle-orm';
import {
  MINUTE_MS,
  type IdentityReader,
  type SessionLimitClockPort,
  type SessionIdlePolicy,
  type User,
  ADMIN_IDLE_MINUTES,
  AUTO_LOGOUT_MINUTES,
} from '@openora/core/contracts';
import {
  createLogger,
  DrizzleService,
  type EventBus,
  createTtlCache,
  type TtlCache,
  type DrizzleDb,
} from '@openora/core/server';
import { type Session, session, user } from '../../schema/index.js';

const logger = createLogger('session-idle');

const LAST_SEEN_THROTTLE_MS = MINUTE_MS;

const FORWARDED_PRESENCE_MAX_ENTRIES = 10_000;

export type SessionIdleServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  identityReader: IdentityReader;
  sessionLimitClock?: SessionLimitClockPort | undefined;
};

type SessionIdleServiceContext = {
  drizzle: DrizzleService;
  events: EventBus;
  identityReader: IdentityReader;
  sessionLimitClock: SessionLimitClockPort | undefined;
  forwarded: TtlCache<true, void>;
};

async function touch(
  deps: SessionIdleServiceContext,
  userId: User['id'],
  sessionId: Session['id'],
  { persist }: { persist: boolean } = { persist: true },
): Promise<'active' | 'expired' | 'idle'> {
  const [row] = await deps.drizzle.db
    .select({
      lastSeenAt: session.lastSeenAt,
      autoLogoutDuration: user.autoLogoutDuration,
      role: user.role,
    })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .limit(1);
  if (!row) {
    return 'expired';
  }

  const windowMinutes: number | undefined =
    row.role === 'player' ? AUTO_LOGOUT_MINUTES[row.autoLogoutDuration] : ADMIN_IDLE_MINUTES;
  if (windowMinutes === undefined) {
    logger.error(
      { userId, sessionId, duration: row.autoLogoutDuration },
      'unknown auto-logout duration',
    );
    if (persist) {
      await expire(deps, userId, sessionId);
    }
    return 'expired';
  }
  const windowMs = windowMinutes * MINUTE_MS;
  const idleForMs = row.lastSeenAt ? Date.now() - row.lastSeenAt.getTime() : null;

  if (idleForMs !== null && idleForMs > windowMs) {
    if (persist) {
      await expire(deps, userId, sessionId);
    }
    return 'idle';
  }

  if (idleForMs === null || idleForMs >= LAST_SEEN_THROTTLE_MS) {
    if (persist) {
      await deps.drizzle.db
        .update(session)
        .set({ lastSeenAt: sql`now()` })
        .where(eq(session.id, sessionId));
    } else {
      await forwardPresence(deps, userId, sessionId);
    }
  }
  return 'active';
}

async function forwardPresence(
  deps: SessionIdleServiceContext,
  userId: User['id'],
  sessionId: Session['id'],
): Promise<void> {
  const inFlight = deps.forwarded.pending(sessionId);
  if (inFlight) {
    return inFlight;
  }
  if (deps.forwarded.get(sessionId)) {
    return;
  }
  const emit = emitPresence(deps, userId, sessionId);
  deps.forwarded.track([sessionId], emit);
  return emit;
}

async function emitPresence(
  deps: SessionIdleServiceContext,
  userId: User['id'],
  sessionId: Session['id'],
): Promise<void> {
  try {
    await deps.drizzle.db.transaction((tx) =>
      deps.events.emitInTransaction(tx, 'identity.session.seen', {
        userId,
        sessionId,
        seenAt: new Date().toISOString(),
      }),
    );
    deps.forwarded.set(sessionId, true);
  } catch (err) {
    logger.error({ err, userId, sessionId }, 'forwarding session presence failed');
  }
}

async function expire(
  deps: SessionIdleServiceContext,
  userId: User['id'],
  sessionId: Session['id'],
): Promise<void> {
  const updated = await deps.drizzle.db.transaction(async (tx) => {
    const ended = await tx
      .update(session)
      .set({ expiresAt: sql`now()`, updatedAt: session.updatedAt })
      .where(and(eq(session.id, sessionId), gt(session.expiresAt, sql`now()`)))
      .returning({ id: session.id });
    if (ended.length > 0) {
      await deps.sessionLimitClock?.signInsEnded(tx, userId);
    }
    return ended;
  });
  if (updated.length === 0) {
    return;
  }

  deps.events.emit('identity.session.revoked', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    sessionId,
    ip: null,
    userAgent: null,
  });
}

export function createSessionIdleService({
  drizzle,
  events,
  identityReader,
  sessionLimitClock,
}: SessionIdleServiceDeps) {
  const deps: SessionIdleServiceContext = {
    forwarded: createTtlCache<true, void>({
      ttlMs: LAST_SEEN_THROTTLE_MS,
      maxEntries: FORWARDED_PRESENCE_MAX_ENTRIES,
    }),
    drizzle,
    events,
    identityReader,
    sessionLimitClock,
  };
  return {
    touch: (userId: User['id'], sessionId: Session['id'], input?: { persist: boolean }) =>
      touch(deps, userId, sessionId, input),
  } satisfies SessionIdlePolicy;
}

export type SessionIdleService = ReturnType<typeof createSessionIdleService>;

export async function stampSessionSeen(
  db: Pick<DrizzleDb, 'update'>,
  { userId, sessionId, seenAt }: { userId: User['id']; sessionId: Session['id']; seenAt: string },
): Promise<void> {
  await db
    .update(session)
    .set({
      lastSeenAt: sql`least(greatest(coalesce(${session.lastSeenAt}, ${seenAt}::timestamptz), ${seenAt}::timestamptz), now())`,
    })
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)));
}
