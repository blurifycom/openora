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

export class SessionIdleService implements SessionIdlePolicy {
  private readonly drizzle: DrizzleService;
  private readonly events: EventBus;
  private readonly identityReader: IdentityReader;
  private readonly sessionLimitClock: SessionLimitClockPort | undefined;
  private readonly forwarded = createTtlCache<true, void>({
    ttlMs: LAST_SEEN_THROTTLE_MS,
    maxEntries: FORWARDED_PRESENCE_MAX_ENTRIES,
  });

  constructor({ drizzle, events, identityReader, sessionLimitClock }: SessionIdleServiceDeps) {
    this.drizzle = drizzle;
    this.events = events;
    this.identityReader = identityReader;
    this.sessionLimitClock = sessionLimitClock;
  }

  async touch(
    userId: User['id'],
    sessionId: Session['id'],
    { persist }: { persist: boolean } = { persist: true },
  ): Promise<'active' | 'expired' | 'idle'> {
    const [row] = await this.drizzle.db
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

    let windowMinutes: number | undefined = ADMIN_IDLE_MINUTES;
    if (row.role === 'player') {
      windowMinutes = AUTO_LOGOUT_MINUTES[row.autoLogoutDuration];
    }
    if (windowMinutes === undefined) {
      logger.error(
        { userId, sessionId, duration: row.autoLogoutDuration },
        'unknown auto-logout duration',
      );
      if (persist) {
        await this.expire(userId, sessionId);
      }
      return 'expired';
    }
    const windowMs = windowMinutes * MINUTE_MS;
    const idleForMs = row.lastSeenAt ? Date.now() - row.lastSeenAt.getTime() : null;

    if (idleForMs !== null && idleForMs > windowMs) {
      if (persist) {
        await this.expire(userId, sessionId);
      }
      return 'idle';
    }

    if (idleForMs === null || idleForMs >= LAST_SEEN_THROTTLE_MS) {
      if (persist) {
        await this.drizzle.db
          .update(session)
          .set({ lastSeenAt: sql`now()` })
          .where(eq(session.id, sessionId));
      } else {
        await this.forwardPresence(userId, sessionId);
      }
    }
    return 'active';
  }

  private async forwardPresence(userId: User['id'], sessionId: Session['id']): Promise<void> {
    const inFlight = this.forwarded.pending(sessionId);
    if (inFlight) {
      return inFlight;
    }
    if (this.forwarded.get(sessionId)) {
      return;
    }
    const emit = this.emitPresence(userId, sessionId);
    this.forwarded.track([sessionId], emit);
    return emit;
  }

  private async emitPresence(userId: User['id'], sessionId: Session['id']): Promise<void> {
    try {
      await this.drizzle.db.transaction((tx) =>
        this.events.emitInTransaction(tx, 'identity.session.seen', {
          userId,
          sessionId,
          seenAt: new Date().toISOString(),
        }),
      );
      this.forwarded.set(sessionId, true);
    } catch (err) {
      logger.error({ err, userId, sessionId }, 'forwarding session presence failed');
    }
  }

  private async expire(userId: User['id'], sessionId: Session['id']): Promise<void> {
    const updated = await this.drizzle.db.transaction(async (tx) => {
      const ended = await tx
        .update(session)
        .set({ expiresAt: sql`now()`, updatedAt: session.updatedAt })
        .where(and(eq(session.id, sessionId), gt(session.expiresAt, sql`now()`)))
        .returning({ id: session.id });
      if (ended.length > 0) {
        await this.sessionLimitClock?.signInsEnded(tx, userId);
      }
      return ended;
    });
    if (updated.length === 0) {
      return;
    }

    this.events.emit('identity.session.revoked', {
      userId,
      playerId: await this.identityReader.getPlayerIdByUserIdSafe(userId),
      sessionId,
      ip: null,
      userAgent: null,
    });
  }
}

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
