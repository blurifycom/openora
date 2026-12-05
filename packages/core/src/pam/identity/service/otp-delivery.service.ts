import { createLogger } from '@openora/core/server';
import type { SmsAdapter, User } from '@openora/core/contracts';

const logger = createLogger('otp-delivery');

export class OtpDeliveryFailedError extends Error {
  override readonly name = 'OtpDeliveryFailedError';
  readonly data = { reason: 'otp_delivery_failed' } as const;

  constructor() {
    super('Could not send your verification code. Please try again.');
  }
}

export async function deliverSmsOtp(
  sms: SmsAdapter,
  params: { to: string; code: string },
  context: { flow: 'phone_verification' | 'phone_login' | 'two_factor'; userId: User['id'] },
): Promise<void> {
  try {
    await sms.sendOtp(params);
  } catch (error) {
    logger.warn(
      {
        flow: context.flow,
        userId: context.userId,
        errorName: error instanceof Error ? error.name : typeof error,
      },
      'otp sms delivery failed',
    );
    throw new OtpDeliveryFailedError();
  }
}
