import { parseCookies } from 'better-auth/cookies';
import { and, eq, ne, lte } from 'drizzle-orm';
import {
  type User,
  MINUTE_MS,
  DAY_MS,
  type ClientMeta,
  type ChangePasswordInput,
} from '@openora/core/contracts';
import {
  DrizzleService,
  type NodeHeaders,
  assertRateLimit,
  extractClientMeta,
} from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { type Session, session, user } from '../../schema/index.js';
import { revokeMcpTokensOf } from '../session/revoke-mcp-tokens-of.js';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { identityLogger } from '../shared/identity-logger.js';

async function sweepRacedSessionsAfterPasswordChange(
  db: DrizzleService['db'],
  params: { userId: User['id']; sparedToken: Session['token']; deadline: Date },
): Promise<Session['id'][]> {
  const { userId, sparedToken, deadline } = params;
  const deleted = await db
    .delete(session)
    .where(
      and(
        eq(session.userId, userId),
        ne(session.token, sparedToken),
        lte(session.createdAt, deadline),
      ),
    )
    .returning({ id: session.id });
  return deleted.map((row) => row.id);
}

function hasDontRememberCookie(headers: Headers): boolean {
  const cookieHeader = headers.get('cookie');
  if (!cookieHeader) {
    return false;
  }
  for (const [name] of parseCookies(cookieHeader)) {
    if (name.endsWith('.dont_remember') || name === 'dont_remember') {
      return true;
    }
  }
  return false;
}

const CHANGE_PASSWORD_RATE_LIMIT = { limit: 5, windowMs: 15 * MINUTE_MS };

const RACED_SESSION_SWEEP_DELAY_MS = 2_000;

const DONT_REMEMBER_SESSION_TTL_MS = DAY_MS;

async function revokeMcpTokensAfterCredentialChange(
  deps: IdentityDeps,
  userId: User['id'],
  meta: ClientMeta,
) {
  try {
    await revokeMcpTokensOf(deps.sessions, userId, userId, meta);
  } catch (err) {
    identityLogger.error({ err, userId }, 'MCP token revocation after a password change failed');
  }
}

export async function changePassword(
  deps: IdentityDeps,
  {
    input,
    reqHeaders,
    resHeaders,
    userId,
    sessionId,
  }: {
    input: ChangePasswordInput;
    reqHeaders: NodeHeaders;
    resHeaders: Headers;
    userId: User['id'];
    sessionId: Session['id'];
  },
) {
  const headers = nodeHeadersToHeaders(reqHeaders);
  await assertRateLimit(deps.limiter, `change-password:${userId}`, CHANGE_PASSWORD_RATE_LIMIT);
  const res = await authApi(deps).changePassword({
    body: {
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
      revokeOtherSessions: true,
    },
    headers,
    asResponse: true,
  });
  await ensureOk(res);
  forwardCookies(res, resHeaders);
  const sweepDeadline = new Date();
  const rotatedToken = await restoreDontRememberExpiry(deps, res, headers);
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const [, playerId] = await Promise.all([
    deps.drizzle.db.update(user).set({ passwordMeetsPolicy: true }).where(eq(user.id, userId)),
    deps.identityReader.getPlayerIdByUserIdSafe(userId),
  ]);
  deps.events.emit('identity.password.changed', {
    userId,
    playerId,
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
  const emitSessionsRevoked = () =>
    deps.events.emit('identity.sessions.revoked_all', {
      userId,
      playerId,
      actorId: userId,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
      exceptSessionId: sessionId,
    });
  emitSessionsRevoked();
  if (rotatedToken) {
    scheduleRacedSessionSweep(
      deps,
      { userId, sparedToken: rotatedToken, deadline: sweepDeadline },
      emitSessionsRevoked,
    );
  }
  await revokeMcpTokensAfterCredentialChange(deps, userId, { ip, userAgent });
  return SUCCESS;
}

async function restoreDontRememberExpiry(
  deps: IdentityDeps,
  res: globalThis.Response,
  headers: Headers,
): Promise<Session['token'] | null> {
  const rotatedToken =
    ((await res.json().catch(() => ({}))) as { token?: string | null }).token ?? null;
  const rotated = rotatedToken
    ? (
        await deps.drizzle.db
          .select({ id: session.id })
          .from(session)
          .where(eq(session.token, rotatedToken))
          .limit(1)
      )[0]
    : undefined;
  if (rotated && hasDontRememberCookie(headers)) {
    await deps.drizzle.db
      .update(session)
      .set({ expiresAt: new Date(Date.now() + DONT_REMEMBER_SESSION_TTL_MS) })
      .where(eq(session.id, rotated.id));
  }
  return rotatedToken;
}

function scheduleRacedSessionSweep(
  deps: IdentityDeps,
  params: { userId: User['id']; sparedToken: Session['token']; deadline: Date },
  onSwept: () => void,
) {
  const timer = setTimeout(() => {
    void sweepRacedSessionsAfterPasswordChange(deps.drizzle.db, params)
      .then((deletedIds) => {
        if (deletedIds.length > 0) {
          onSwept();
        }
      })
      .catch((err: unknown) => {
        identityLogger.warn(
          { err, userId: params.userId },
          'post-password-change session sweep failed',
        );
      });
  }, RACED_SESSION_SWEEP_DELAY_MS);
  timer.unref?.();
}
