import { ORPCError } from '@orpc/server';
import {
  type PhoneLoginOtpInvalidReason,
  PhoneLoginOtpInvalidReasonSchema,
  PhoneLoginErrorReasonSchema,
} from '@openora/core/contracts';

export function OtpCooldownError(retryAfterMs: number) {
  return new ORPCError('TOO_MANY_REQUESTS', {
    message: 'A code was already sent. Please wait before requesting another.',
    data: { retryAfterMs },
  });
}

export function OtpInvalidError(attemptsRemaining: number, reason: PhoneLoginOtpInvalidReason) {
  return new ORPCError('UNPROCESSABLE_CONTENT', {
    message: reason === 'expired' ? 'The code has expired.' : 'The code is invalid.',
    data: { attemptsRemaining, reason: PhoneLoginOtpInvalidReasonSchema.enum[reason] },
  });
}

export function OtpCancelledError() {
  return new ORPCError('FORBIDDEN', {
    message: 'Too many incorrect attempts. Please request a new code.',
    data: { reason: PhoneLoginErrorReasonSchema.enum.otp_cancelled },
  });
}
