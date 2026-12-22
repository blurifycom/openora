import { and, eq, gt } from 'drizzle-orm';
import {
  MINUTE_MS,
  type PhoneLoginRequestInput,
  ClientMeta,
  type PhoneLoginRequestOutput,
} from '@openora/core/contracts';
import { assertRateLimit } from '@openora/core/server';
import { generateCode, hashCode, deliverOtp } from '../../../shared/otp.js';
import { user, smsOtpSession } from '../../schema/index.js';
import { phoneOtpShadowKey, phoneShadowGet, phoneShadowSet } from './phone-otp-shadow-key.js';
import { phoneOtpPolicy } from './phone-otp-policy.js';
import { OtpCooldownError } from './phone.errors.js';
import type { PhoneDeps } from './phone.types.js';

const OTP_REQUEST_RATE_LIMIT = {
  limit: 3,
  windowMs: 15 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export async function requestPhoneLoginOtp(
  deps: PhoneDeps,
  input: PhoneLoginRequestInput & ClientMeta,
): Promise<PhoneLoginRequestOutput> {
  const { phone } = input;
  await assertRateLimit(deps.limiter, `phone-otp-req:${phone}`, OTP_REQUEST_RATE_LIMIT);

  const now = Date.now();
  const expiresAt = new Date(now + phoneOtpPolicy.ttlMs);
  const resendAfter = new Date(now + phoneOtpPolicy.resendCooldownMs);

  const [account] = await deps.drizzle.db
    .select({
      id: user.id,
      phoneVerified: user.phoneVerified,
      twoFactorEnabled: user.twoFactorEnabled,
    })
    .from(user)
    .where(and(eq(user.phoneNumber, phone), eq(user.role, 'player')))
    .limit(1);

  if (!account || !account.phoneVerified || account.twoFactorEnabled) {
    const key = phoneOtpShadowKey(phone);
    const shadow = await phoneShadowGet(deps, key);
    if (shadow && now - shadow.createdAt < phoneOtpPolicy.resendCooldownMs) {
      throw OtpCooldownError(phoneOtpPolicy.resendCooldownMs - (now - shadow.createdAt));
    }
    await phoneShadowSet(deps, key, { createdAt: now, failedAttempts: 0 });
    return { expiresAt: expiresAt.toISOString(), resendAfter: resendAfter.toISOString() };
  }

  const [existing] = await deps.drizzle.db
    .select({ createdAt: smsOtpSession.createdAt })
    .from(smsOtpSession)
    .where(and(eq(smsOtpSession.userId, account.id), gt(smsOtpSession.expiresAt, new Date())))
    .limit(1);

  if (existing && now - existing.createdAt.getTime() < phoneOtpPolicy.resendCooldownMs) {
    throw OtpCooldownError(phoneOtpPolicy.resendCooldownMs - (now - existing.createdAt.getTime()));
  }

  const code = generateCode();
  const codeHash = hashCode(code);
  await deliverOtp(() => deps.sms.sendOtp({ to: phone, code }), {
    flow: 'phone_login',
    channel: 'sms',
    userId: account.id,
  });

  await deps.drizzle.db
    .insert(smsOtpSession)
    .values({ userId: account.id, phone, codeHash, expiresAt })
    .onConflictDoUpdate({
      target: smsOtpSession.userId,
      set: { phone, codeHash, expiresAt, failedAttempts: 0, createdAt: new Date() },
    });

  const ip = input.ip ?? null;
  const userAgent = input.userAgent ?? null;
  if (existing) {
    deps.events.emit('identity.phone_otp.cancelled', {
      userId: account.id,
      reason: 'new_otp_requested',
      ip,
      userAgent,
    });
  }
  deps.events.emit('identity.phone_otp.requested', { userId: account.id, ip, userAgent });

  return { expiresAt: expiresAt.toISOString(), resendAfter: resendAfter.toISOString() };
}
