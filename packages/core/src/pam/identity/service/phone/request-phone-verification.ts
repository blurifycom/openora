import { ORPCError } from '@orpc/server';
import { eq, and, gt } from 'drizzle-orm';
import {
  MINUTE_MS,
  type User,
  type PhoneVerificationRequestInput,
  type ClientMeta,
  type PhoneVerificationRequestOutput,
} from '@openora/core/contracts';
import { type NodeHeaders, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { generateCode, deliverOtp, hashCode } from '../../../shared/otp.js';
import { type Session, user, phoneVerificationSession } from '../../schema/index.js';
import { assertFreshReauthentication } from '../two-factor/assert-fresh-reauthentication.js';
import { phoneOtpPolicy } from './phone-otp-policy.js';
import type { PhoneDeps } from './phone.types.js';

const REQUEST_RATE_LIMIT = { limit: 3, windowMs: 15 * MINUTE_MS, onUnavailable: 'deny' } as const;

export function phoneVerificationCooldownError(retryAfterMs: number) {
  return new ORPCError('TOO_MANY_REQUESTS', {
    message: 'A code was already sent. Please wait before requesting another.',
    data: { retryAfterMs },
  });
}

type PhoneVerificationRequest = {
  userId: User['id'];
  sessionId: Session['id'];
  input: PhoneVerificationRequestInput;
  reqHeaders: NodeHeaders;
  meta: ClientMeta;
};

export async function requestPhoneVerification(
  deps: PhoneDeps,
  request: PhoneVerificationRequest,
): Promise<PhoneVerificationRequestOutput> {
  const { userId, sessionId, input } = request;
  await assertRateLimit(deps.limiter, `phone-verification-request:${userId}`, REQUEST_RATE_LIMIT);
  await assertReauthenticatedPlayer(deps, request);

  const now = new Date();
  const expiresAt = new Date(now.getTime() + phoneOtpPolicy.ttlMs);
  const accepted = {
    expiresAt: expiresAt.toISOString(),
    resendAfter: new Date(now.getTime() + phoneOtpPolicy.resendCooldownMs).toISOString(),
  };
  const [phoneOwner] = await deps.drizzle.db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.phoneNumber, input.phone))
    .limit(1);
  if (phoneOwner && phoneOwner.id !== userId) {
    return accepted;
  }

  const [existing] = await deps.drizzle.db
    .select({ createdAt: phoneVerificationSession.createdAt })
    .from(phoneVerificationSession)
    .where(
      and(eq(phoneVerificationSession.userId, userId), gt(phoneVerificationSession.expiresAt, now)),
    )
    .limit(1);
  const elapsedMs = existing
    ? now.getTime() - existing.createdAt.getTime()
    : phoneOtpPolicy.resendCooldownMs;
  if (elapsedMs < phoneOtpPolicy.resendCooldownMs) {
    throw phoneVerificationCooldownError(phoneOtpPolicy.resendCooldownMs - elapsedMs);
  }

  await sendVerificationCode(deps, { userId, sessionId, phone: input.phone, now, expiresAt });
  return accepted;
}

async function assertReauthenticatedPlayer(
  deps: PhoneDeps,
  { userId, input, reqHeaders, meta }: PhoneVerificationRequest,
) {
  const [caller] = await deps.drizzle.db
    .select({ role: user.role, twoFactorEnabled: user.twoFactorEnabled })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!caller) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  if (caller.role !== 'player') {
    throw new ORPCError('FORBIDDEN', {
      message: 'Only players can verify a phone number.',
    });
  }
  await assertFreshReauthentication({
    drizzle: deps.drizzle,
    auth: deps.auth,
    twoFactorLockout: deps.twoFactorLockout,
    userId,
    headers: nodeHeadersToHeaders(reqHeaders),
    currentPassword: input.currentPassword,
    totpCode: input.totpCode,
    twoFactorEnabled: caller.twoFactorEnabled ?? false,
    meta,
  });
}

async function sendVerificationCode(
  deps: PhoneDeps,
  {
    userId,
    sessionId,
    phone,
    now,
    expiresAt,
  }: {
    userId: User['id'];
    sessionId: Session['id'];
    phone: string;
    now: Date;
    expiresAt: Date;
  },
) {
  const code = generateCode();
  await deliverOtp(() => deps.sms.sendOtp({ to: phone, code }), {
    flow: 'phone_verification',
    channel: 'sms',
    userId,
  });
  const pending = {
    sessionId,
    phone,
    codeHash: hashCode(code),
    reauthenticatedAt: now,
    expiresAt,
  };
  await deps.drizzle.db
    .insert(phoneVerificationSession)
    .values({ userId, ...pending })
    .onConflictDoUpdate({
      target: phoneVerificationSession.userId,
      set: { ...pending, failedAttempts: 0, createdAt: now },
    });
}
