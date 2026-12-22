import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import {
  MINUTE_MS,
  type User,
  type PhoneLoginVerifyInput,
  type ClientMeta,
  PhoneLoginErrorReasonSchema,
} from '@openora/core/contracts';
import { assertRateLimit } from '@openora/core/server';
import { user } from '../../schema/index.js';
import {
  CLEARED_LOCKOUT,
  OPEN_LOCKOUT,
  clearLockout,
  resetLockoutTier,
} from '../login/clear-lockout.js';
import { createAccountLockedError } from '../login/login.errors.js';
import { hasFailedLoginWindowExpired } from '../login/compute-lockout-tier.js';
import { makeUnlockedSecurityState } from '../login/make-login-security-state.js';
import { assertAccountNotBlocked } from '../eligibility/assert-account-not-blocked.js';
import { assertCountryAllowed } from '../eligibility/assert-country-allowed.js';
import { assertPhoneLoginCode } from './assert-phone-login-code.js';
import { openPhoneLoginSession } from './open-phone-login-session.js';
import type { PhoneDeps } from './phone.types.js';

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
  deps: PhoneDeps,
  input: PhoneLoginVerifyInput & ClientMeta,
  resHeaders: Headers,
) {
  const { phone, code, rememberMe, timezone, ip = null, userAgent = null } = input;
  await assertRateLimit(deps.limiter, `phone-otp-verify:${phone}`, OTP_VERIFY_RATE_LIMIT);

  const otp = await assertPhoneLoginCode(deps, { phone, code, ip, userAgent });
  const account = await loadUnlockedAccount(deps, otp.userId);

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

  const loginSession = await openPhoneLoginSession(
    deps,
    { otpId: otp.id, userId: account.id, playerId, rememberMe, timezone, ip, userAgent },
    resHeaders,
  );

  return {
    user: serializeUser(account),
    session: loginSession,
    security: makeUnlockedSecurityState(deps.options),
  };
}

async function loadUnlockedAccount(deps: PhoneDeps, userId: User['id']) {
  const [account] = await deps.drizzle.db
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
    .where(eq(user.id, userId))
    .limit(1);
  if (!account) {
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Account not found.' });
  }

  const nowMs = Date.now();
  if (account.lockoutUntil && account.lockoutUntil.getTime() > nowMs) {
    throw createAccountLockedError(account.lockoutUntil);
  }

  if (hasFailedLoginWindowExpired(account.lastFailedLoginAt, account.lastLockoutAt, nowMs)) {
    await resetLockoutTier(deps, account.id);
    return { ...account, ...CLEARED_LOCKOUT };
  }
  if (account.lockoutUntil) {
    await clearLockout(deps, account.id);
    return { ...account, ...OPEN_LOCKOUT };
  }
  return account;
}
