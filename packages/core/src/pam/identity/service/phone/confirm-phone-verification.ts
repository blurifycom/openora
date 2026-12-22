import { ORPCError } from '@orpc/server';
import { and, eq, gt, sql } from 'drizzle-orm';
import {
  MINUTE_MS,
  type User,
  type PhoneVerificationConfirmInput,
  type ClientMeta,
  type SecurityControls,
} from '@openora/core/contracts';
import { assertRateLimit, isUniqueConstraintViolation } from '@openora/core/server';
import { hashCode } from '../../../shared/otp.js';
import { type Session, phoneVerificationSession, user } from '../../schema/index.js';
import { getSecurityControls } from '../security/get-security-controls.js';
import { phoneOtpPolicy } from './phone-otp-policy.js';
import type { PhoneDeps } from './phone.types.js';

const REAUTH_TTL_MS = 5 * MINUTE_MS;

const VERIFY_RATE_LIMIT = { limit: 10, windowMs: 5 * MINUTE_MS, onUnavailable: 'deny' } as const;

export function phoneVerificationInvalidError() {
  return new ORPCError('UNPROCESSABLE_CONTENT', { message: 'The code is invalid or expired.' });
}

export async function confirmPhoneVerification(
  deps: PhoneDeps,
  {
    userId,
    sessionId,
    input,
    meta,
  }: {
    userId: User['id'];
    sessionId: Session['id'];
    input: PhoneVerificationConfirmInput;
    meta: ClientMeta;
  },
): Promise<SecurityControls> {
  await assertRateLimit(deps.limiter, `phone-verification-confirm:${userId}`, VERIFY_RATE_LIMIT);
  const now = new Date();
  const [otp] = await deps.drizzle.db
    .select({
      id: phoneVerificationSession.id,
      sessionId: phoneVerificationSession.sessionId,
      phone: phoneVerificationSession.phone,
      codeHash: phoneVerificationSession.codeHash,
      reauthenticatedAt: phoneVerificationSession.reauthenticatedAt,
      failedAttempts: phoneVerificationSession.failedAttempts,
    })
    .from(phoneVerificationSession)
    .where(
      and(eq(phoneVerificationSession.userId, userId), gt(phoneVerificationSession.expiresAt, now)),
    )
    .limit(1);
  if (
    !otp ||
    otp.sessionId !== sessionId ||
    now.getTime() - otp.reauthenticatedAt.getTime() > REAUTH_TTL_MS
  ) {
    throw phoneVerificationInvalidError();
  }

  if (hashCode(input.code) !== otp.codeHash) {
    await recordWrongCode(deps, otp.id);
    throw phoneVerificationInvalidError();
  }

  const { previousPhoneVerified } = await applyVerifiedPhone(deps, { otp, userId });
  const controls = await getSecurityControls(deps.drizzle, userId, deps.trustedDeviceDays);
  if (!controls) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  deps.events.emit('identity.phone.verified', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    previousPhoneVerified,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return controls;
}

async function recordWrongCode(
  deps: PhoneDeps,
  otpId: (typeof phoneVerificationSession.$inferSelect)['id'],
) {
  const [attempt] = await deps.drizzle.db
    .update(phoneVerificationSession)
    .set({ failedAttempts: sql`${phoneVerificationSession.failedAttempts} + 1` })
    .where(eq(phoneVerificationSession.id, otpId))
    .returning({ failedAttempts: phoneVerificationSession.failedAttempts });
  if (attempt !== undefined && attempt.failedAttempts >= phoneOtpPolicy.maxVerifyAttempts) {
    await deps.drizzle.db
      .delete(phoneVerificationSession)
      .where(eq(phoneVerificationSession.id, otpId));
  }
}

async function applyVerifiedPhone(
  deps: PhoneDeps,
  { otp, userId }: { otp: { id: string; phone: string }; userId: User['id'] },
) {
  try {
    return await deps.drizzle.db.transaction(async (tx) => {
      const [consumed] = await tx
        .delete(phoneVerificationSession)
        .where(eq(phoneVerificationSession.id, otp.id))
        .returning({ id: phoneVerificationSession.id });
      if (!consumed) {
        throw phoneVerificationInvalidError();
      }
      const [before] = await tx
        .select({ phoneVerified: user.phoneVerified })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1);
      const [updated] = await tx
        .update(user)
        .set({ phoneNumber: otp.phone, phoneVerified: true, phoneVerifiedAt: new Date() })
        .where(eq(user.id, userId))
        .returning({ id: user.id });
      if (!updated) {
        throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
      }
      return { previousPhoneVerified: before?.phoneVerified ?? false };
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error, 'user_phoneNumber_unique')) {
      throw new ORPCError('CONFLICT', { message: 'Phone number is unavailable.' });
    }
    throw error;
  }
}
