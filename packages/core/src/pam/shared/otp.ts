import { createHash, randomInt } from 'node:crypto';
import { createLogger } from '@openora/core/server';
import type { User } from '@openora/core/contracts';

const logger = createLogger('otp-delivery');

export const OTP_DELIVERY_FLOWS = ['phone_verification', 'phone_login', 'two_factor'] as const;
export type OtpDeliveryFlow = (typeof OTP_DELIVERY_FLOWS)[number];

export const OTP_DELIVERY_CHANNELS = ['sms', 'email'] as const;
export type OtpDeliveryChannel = (typeof OTP_DELIVERY_CHANNELS)[number];

export class OtpDeliveryFailedError extends Error {
  override readonly name = 'OtpDeliveryFailedError';
  readonly data = { reason: 'otp_delivery_failed' } as const;

  constructor() {
    super('Could not send your verification code. Please try again.');
  }
}

export function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

export function generateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export async function deliverOtp(
  send: () => Promise<void>,
  context: { flow: OtpDeliveryFlow; channel: OtpDeliveryChannel; userId: User['id'] },
): Promise<void> {
  try {
    await send();
  } catch (error) {
    logger.warn(
      { ...context, errorName: error instanceof Error ? error.name : typeof error },
      'otp delivery failed',
    );
    throw new OtpDeliveryFailedError();
  }
}
