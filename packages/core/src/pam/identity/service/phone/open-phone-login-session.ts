import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DAY_MS, type ClientMeta, type User } from '@openora/core/contracts';
import { signSessionCookie } from '@openora/core/server';
import { user, smsOtpSession, session } from '../../schema/index.js';
import { captureTimezone } from '../login/capture-timezone.js';
import { CLEARED_LOCKOUT } from '../login/clear-lockout.js';
import type { PhoneDeps } from './phone.types.js';

const SESSION_TTL_MS = DAY_MS;

const REMEMBER_ME_TTL_MS = 30 * DAY_MS;

type PhoneLogin = Required<ClientMeta> & {
  otpId: (typeof smsOtpSession.$inferSelect)['id'];
  userId: User['id'];
  playerId: string | null;
  rememberMe: boolean | undefined;
  timezone: string | undefined;
};

export async function openPhoneLoginSession(
  deps: PhoneDeps,
  { otpId, userId, playerId, rememberMe, timezone, ip, userAgent }: PhoneLogin,
  resHeaders: Headers,
) {
  const token = randomUUID();
  const expiresAt = new Date(Date.now() + (rememberMe ? REMEMBER_ME_TTL_MS : SESSION_TTL_MS));
  await deps.drizzle.db.transaction(async (t) => {
    await t.delete(smsOtpSession).where(eq(smsOtpSession.id, otpId));
    await t.insert(session).values({
      id: randomUUID(),
      token,
      userId,
      expiresAt,
      ipAddress: ip,
      userAgent,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await t.update(user).set(CLEARED_LOCKOUT).where(eq(user.id, userId));
  });

  deps.events.emit('identity.user.phone_login', {
    userId,
    playerId,
    method: 'phone',
    ip,
    userAgent,
  });
  deps.events.emit('identity.authentication.succeeded', {
    userId,
    playerId,
    method: 'phone',
    ip,
    userAgent,
  });

  await captureTimezone(deps.playerProvisioning, userId, timezone);
  await appendSessionCookies(deps, resHeaders, { token, expiresAt, rememberMe });
  return { token, expiresAt: expiresAt.toISOString() };
}

async function appendSessionCookies(
  deps: PhoneDeps,
  resHeaders: Headers,
  {
    token,
    expiresAt,
    rememberMe,
  }: { token: string; expiresAt: Date; rememberMe: boolean | undefined },
) {
  const authContext = await deps.auth.$context;
  const maxAgeSeconds = rememberMe
    ? Math.max(0, Math.round((expiresAt.getTime() - Date.now()) / 1000))
    : undefined;
  resHeaders.append(
    'set-cookie',
    signSessionCookie({
      token,
      sessionCookie: authContext.authCookies.sessionToken,
      secret: authContext.secret,
      maxAgeSeconds,
    }),
  );

  if (!rememberMe) {
    resHeaders.append(
      'set-cookie',
      signSessionCookie({
        token: 'true',
        sessionCookie: authContext.authCookies.dontRememberToken,
        secret: authContext.secret,
      }),
    );
  }
}
