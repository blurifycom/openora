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
import type { PhoneVerificationDeps } from './phone.types.js';

const OTP_TTL_MS = 5 * MINUTE_MS;

const RESEND_COOLDOWN_MS = MINUTE_MS;

const REQUEST_RATE_LIMIT = { limit: 3, windowMs: 15 * MINUTE_MS, onUnavailable: 'deny' } as const;

export function phoneVerificationCooldownError(retryAfterMs: number) {
  return new ORPCError('TOO_MANY_REQUESTS', {
    message: 'A code was already sent. Please wait before requesting another.',
    data: { retryAfterMs },
  });
}

export async function requestPhoneVerification(
  deps: PhoneVerificationDeps,
  {
    userId,
    sessionId,
    input,
    reqHeaders,
    meta,
  }: {
    userId: User['id'];
    sessionId: Session['id'];
    input: PhoneVerificationRequestInput;
    reqHeaders: NodeHeaders;
    meta: ClientMeta;
  },
): Promise<PhoneVerificationRequestOutput> {
  await assertRateLimit(deps.limiter, `phone-verification-request:${userId}`, REQUEST_RATE_LIMIT);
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

  const now = new Date();
  const [phoneOwner] = await deps.drizzle.db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.phoneNumber, input.phone))
    .limit(1);
  if (phoneOwner && phoneOwner.id !== userId) {
    return {
      expiresAt: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
      resendAfter: new Date(now.getTime() + RESEND_COOLDOWN_MS).toISOString(),
    };
  }

  const [existing] = await deps.drizzle.db
    .select({ createdAt: phoneVerificationSession.createdAt })
    .from(phoneVerificationSession)
    .where(
      and(eq(phoneVerificationSession.userId, userId), gt(phoneVerificationSession.expiresAt, now)),
    )
    .limit(1);
  const elapsedMs = existing ? now.getTime() - existing.createdAt.getTime() : RESEND_COOLDOWN_MS;
  if (elapsedMs < RESEND_COOLDOWN_MS) {
    throw phoneVerificationCooldownError(RESEND_COOLDOWN_MS - elapsedMs);
  }

  const code = generateCode();
  await deliverOtp(() => deps.sms.sendOtp({ to: input.phone, code }), {
    flow: 'phone_verification',
    channel: 'sms',
    userId,
  });
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
  await deps.drizzle.db
    .insert(phoneVerificationSession)
    .values({
      userId,
      sessionId,
      phone: input.phone,
      codeHash: hashCode(code),
      reauthenticatedAt: now,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: phoneVerificationSession.userId,
      set: {
        sessionId,
        phone: input.phone,
        codeHash: hashCode(code),
        reauthenticatedAt: now,
        expiresAt,
        failedAttempts: 0,
        createdAt: now,
      },
    });
  return {
    expiresAt: expiresAt.toISOString(),
    resendAfter: new Date(now.getTime() + RESEND_COOLDOWN_MS).toISOString(),
  };
}
