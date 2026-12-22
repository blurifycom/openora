import { ORPCError } from '@orpc/server';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  DAY_MS,
  MINUTE_MS,
  type User,
  type PhoneLoginVerifyInput,
  ClientMeta,
  PhoneLoginErrorReasonSchema,
} from '@openora/core/contracts';
import { assertRateLimit, invalidate, signSessionCookie } from '@openora/core/server';
import { hashCode } from '../../../shared/otp.js';
import { user, smsOtpSession, session } from '../../schema/index.js';
import { captureTimezone } from '../login/capture-timezone.js';
import { createAccountLockedError } from '../login/login.errors.js';
import { hasFailedLoginWindowExpired } from '../login/compute-lockout-tier.js';
import {
  makeLoginSecurityState,
  DEFAULT_MAX_LOGIN_ATTEMPTS,
} from '../login/make-login-security-state.js';
import { assertAccountNotBlocked } from '../eligibility/assert-account-not-blocked.js';
import { assertCountryAllowed } from '../eligibility/assert-country-allowed.js';
import { phoneOtpShadowKey, phoneShadowGet, phoneShadowSet } from './phone-otp-shadow-key.js';
import { OtpInvalidError, OtpCancelledError } from './phone.errors.js';
import type { PhoneLoginDeps } from './phone.types.js';
import { OTP_TTL_MS } from './request-phone-login-otp.js';

const MAX_VERIFY_ATTEMPTS = 5;

const SESSION_TTL_MS = DAY_MS;

const REMEMBER_ME_TTL_MS = 30 * DAY_MS;

const OTP_VERIFY_RATE_LIMIT = {
  limit: 10,
  windowMs: 5 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

type UserRow = Pick<
  typeof user.$inferSelect,
  | 'id'
  | 'email'
  | 'name'
  | 'username'
  | 'emailVerified'
  | 'image'
  | 'theme'
  | 'language'
  | 'phoneNumber'
  | 'phoneVerified'
  | 'twoFactorEnabled'
  | 'createdAt'
  | 'updatedAt'
>;

function serializeUser(u: UserRow): User {
  const base = {
    id: u.id,
    email: u.email,
    name: u.name,
    username: u.username,
    emailVerified: u.emailVerified,
    theme: u.theme,
    language: u.language,
    phoneNumber: u.phoneNumber,
    phoneVerified: u.phoneVerified,
    twoFactorEnabled: u.twoFactorEnabled ?? false,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
  return u.image !== null && u.image !== undefined ? { ...base, image: u.image } : base;
}

export async function verifyPhoneLoginOtp(
  deps: PhoneLoginDeps,
  input: PhoneLoginVerifyInput & ClientMeta,
  resHeaders: Headers,
) {
  const { phone, code, rememberMe, timezone, ip = null, userAgent = null } = input;
  await assertRateLimit(deps.limiter, `phone-otp-verify:${phone}`, OTP_VERIFY_RATE_LIMIT);

  const [otp] = await deps.drizzle.db
    .select({
      id: smsOtpSession.id,
      userId: smsOtpSession.userId,
      codeHash: smsOtpSession.codeHash,
      expiresAt: smsOtpSession.expiresAt,
      failedAttempts: smsOtpSession.failedAttempts,
    })
    .from(smsOtpSession)
    .where(eq(smsOtpSession.phone, phone))
    .limit(1);

  if (!otp) {
    const key = phoneOtpShadowKey(phone);
    const shadow = await phoneShadowGet(deps, key);
    if (!shadow) {
      throw OtpInvalidError(MAX_VERIFY_ATTEMPTS - 1, 'wrong_code');
    }
    if (Date.now() - shadow.createdAt >= OTP_TTL_MS) {
      throw OtpInvalidError(MAX_VERIFY_ATTEMPTS - shadow.failedAttempts, 'expired');
    }
    const newAttempts = shadow.failedAttempts + 1;
    if (newAttempts >= MAX_VERIFY_ATTEMPTS) {
      await invalidate(deps.cache, key);
      throw OtpCancelledError();
    }
    await phoneShadowSet(deps, key, { createdAt: shadow.createdAt, failedAttempts: newAttempts });
    throw OtpInvalidError(MAX_VERIFY_ATTEMPTS - newAttempts, 'wrong_code');
  }
  if (otp.expiresAt.getTime() < Date.now()) {
    throw OtpInvalidError(MAX_VERIFY_ATTEMPTS - otp.failedAttempts, 'expired');
  }

  if (hashCode(code) !== otp.codeHash) {
    const [row] = await deps.drizzle.db
      .update(smsOtpSession)
      .set({ failedAttempts: sql`${smsOtpSession.failedAttempts} + 1` })
      .where(eq(smsOtpSession.id, otp.id))
      .returning({ failedAttempts: smsOtpSession.failedAttempts });
    const newAttempts = row?.failedAttempts;

    if (newAttempts === undefined || newAttempts >= MAX_VERIFY_ATTEMPTS) {
      if (newAttempts !== undefined) {
        await deps.drizzle.db.delete(smsOtpSession).where(eq(smsOtpSession.id, otp.id));
        deps.events.emit('identity.phone_otp.cancelled', {
          userId: otp.userId,
          reason: 'max_attempts',
          ip,
          userAgent,
        });
      }
      throw OtpCancelledError();
    }
    throw OtpInvalidError(MAX_VERIFY_ATTEMPTS - newAttempts, 'wrong_code');
  }

  let [account] = await deps.drizzle.db
    .select({
      id: user.id,
      email: user.email,
      name: user.name,
      username: user.username,
      emailVerified: user.emailVerified,
      image: user.image,
      theme: user.theme,
      language: user.language,
      phoneNumber: user.phoneNumber,
      phoneVerified: user.phoneVerified,
      twoFactorEnabled: user.twoFactorEnabled,
      role: user.role,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
      failedLoginAttempts: user.failedLoginAttempts,
      lockoutUntil: user.lockoutUntil,
      lockoutCount: user.lockoutCount,
      lastLockoutAt: user.lastLockoutAt,
      lastFailedLoginAt: user.lastFailedLoginAt,
      isActive: user.isActive,
    })
    .from(user)
    .where(eq(user.id, otp.userId))
    .limit(1);
  if (!account) {
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Account not found.' });
  }

  const nowMs = Date.now();
  if (account.lockoutUntil && account.lockoutUntil.getTime() > nowMs) {
    throw createAccountLockedError(account.lockoutUntil);
  }

  if (hasFailedLoginWindowExpired(account.lastFailedLoginAt, account.lastLockoutAt, nowMs)) {
    await deps.drizzle.db
      .update(user)
      .set({
        failedLoginAttempts: 0,
        lockoutUntil: null,
        lockoutCount: 0,
        lastLockoutAt: null,
        lastFailedLoginAt: null,
      })
      .where(eq(user.id, account.id));
    account = {
      ...account,
      failedLoginAttempts: 0,
      lockoutUntil: null,
      lockoutCount: 0,
      lastLockoutAt: null,
      lastFailedLoginAt: null,
    };
  } else if (account.lockoutUntil && account.lockoutUntil.getTime() <= nowMs) {
    await deps.drizzle.db
      .update(user)
      .set({ failedLoginAttempts: 0, lockoutUntil: null })
      .where(eq(user.id, account.id));
    account = { ...account, failedLoginAttempts: 0, lockoutUntil: null };
  }

  const playerId = await assertAccountNotBlocked(
    { drizzle: deps.drizzle, events: deps.events },
    account,
    { ip, userAgent },
    {
      revokeSessions: false,
      errorData: {
        rgBlocked: { reason: PhoneLoginErrorReasonSchema.enum.rg_blocked },
        suspended: { reason: PhoneLoginErrorReasonSchema.enum.account_suspended },
        inactive: { reason: PhoneLoginErrorReasonSchema.enum.account_suspended },
      },
    },
  );
  await assertCountryAllowed(deps.geoCheck, account, ip);

  if (account.twoFactorEnabled) {
    throw new ORPCError('FORBIDDEN', {
      message: 'Phone login requires an authenticator challenge for this account.',
    });
  }

  const token = randomUUID();
  const sessionExpiresAt = new Date(
    Date.now() + (rememberMe ? REMEMBER_ME_TTL_MS : SESSION_TTL_MS),
  );
  await deps.drizzle.db.transaction(async (t) => {
    await t.delete(smsOtpSession).where(eq(smsOtpSession.id, otp.id));
    await t.insert(session).values({
      id: randomUUID(),
      token,
      userId: account.id,
      expiresAt: sessionExpiresAt,
      ipAddress: ip,
      userAgent,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await t
      .update(user)
      .set({
        failedLoginAttempts: 0,
        lockoutUntil: null,
        lockoutCount: 0,
        lastLockoutAt: null,
        lastFailedLoginAt: null,
      })
      .where(eq(user.id, account.id));
  });

  deps.events.emit('identity.user.phone_login', {
    userId: account.id,
    playerId,
    method: 'phone',
    ip,
    userAgent,
  });
  deps.events.emit('identity.authentication.succeeded', {
    userId: account.id,
    playerId,
    method: 'phone',
    ip,
    userAgent,
  });

  await captureTimezone(deps.playerProvisioning, account.id, timezone);

  const authContext = await deps.auth.$context;

  const maxAgeSeconds = rememberMe
    ? Math.max(0, Math.round((sessionExpiresAt.getTime() - Date.now()) / 1000))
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

  return {
    user: serializeUser(account),
    session: { token, expiresAt: sessionExpiresAt.toISOString() },
    security: makeLoginSecurityState({
      failedLoginAttempts: 0,
      maxAttempts: deps.options?.lockout?.maxAttempts ?? DEFAULT_MAX_LOGIN_ATTEMPTS,
      lockoutUntil: null,
    }),
  };
}
