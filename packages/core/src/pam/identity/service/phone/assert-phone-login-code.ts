import { eq, sql } from 'drizzle-orm';
import type { ClientMeta, PhoneLoginVerifyInput } from '@openora/core/contracts';
import { invalidate } from '@openora/core/server';
import { hashCode } from '../../../shared/otp.js';
import { smsOtpSession } from '../../schema/index.js';
import { phoneOtpShadowKey, phoneShadowGet, phoneShadowSet } from './phone-otp-shadow-key.js';
import { phoneOtpPolicy } from './phone-otp-policy.js';
import { OtpInvalidError, OtpCancelledError } from './phone.errors.js';
import type { PhoneDeps } from './phone.types.js';

type CodeAttempt = Pick<PhoneLoginVerifyInput, 'phone' | 'code'> & Required<ClientMeta>;

export async function assertPhoneLoginCode(
  deps: PhoneDeps,
  { phone, code, ip, userAgent }: CodeAttempt,
) {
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
    return rejectUnknownPhone(deps, phone);
  }
  if (otp.expiresAt.getTime() < Date.now()) {
    throw OtpInvalidError(phoneOtpPolicy.maxVerifyAttempts - otp.failedAttempts, 'expired');
  }
  if (hashCode(code) !== otp.codeHash) {
    return rejectWrongCode(deps, otp, { ip, userAgent });
  }
  return otp;
}

async function rejectUnknownPhone(deps: PhoneDeps, phone: string): Promise<never> {
  const key = phoneOtpShadowKey(phone);
  const shadow = await phoneShadowGet(deps, key);
  if (!shadow) {
    throw OtpInvalidError(phoneOtpPolicy.maxVerifyAttempts - 1, 'wrong_code');
  }
  if (Date.now() - shadow.createdAt >= phoneOtpPolicy.ttlMs) {
    throw OtpInvalidError(phoneOtpPolicy.maxVerifyAttempts - shadow.failedAttempts, 'expired');
  }
  const newAttempts = shadow.failedAttempts + 1;
  if (newAttempts >= phoneOtpPolicy.maxVerifyAttempts) {
    await invalidate(deps.cache, key);
    throw OtpCancelledError();
  }
  await phoneShadowSet(deps, key, { createdAt: shadow.createdAt, failedAttempts: newAttempts });
  throw OtpInvalidError(phoneOtpPolicy.maxVerifyAttempts - newAttempts, 'wrong_code');
}

async function rejectWrongCode(
  deps: PhoneDeps,
  otp: Pick<typeof smsOtpSession.$inferSelect, 'id' | 'userId'>,
  { ip, userAgent }: Required<ClientMeta>,
): Promise<never> {
  const [row] = await deps.drizzle.db
    .update(smsOtpSession)
    .set({ failedAttempts: sql`${smsOtpSession.failedAttempts} + 1` })
    .where(eq(smsOtpSession.id, otp.id))
    .returning({ failedAttempts: smsOtpSession.failedAttempts });
  const newAttempts = row?.failedAttempts;

  if (newAttempts === undefined) {
    throw OtpCancelledError();
  }
  if (newAttempts >= phoneOtpPolicy.maxVerifyAttempts) {
    await deps.drizzle.db.delete(smsOtpSession).where(eq(smsOtpSession.id, otp.id));
    deps.events.emit('identity.phone_otp.cancelled', {
      userId: otp.userId,
      reason: 'max_attempts',
      ip,
      userAgent,
    });
    throw OtpCancelledError();
  }
  throw OtpInvalidError(phoneOtpPolicy.maxVerifyAttempts - newAttempts, 'wrong_code');
}
