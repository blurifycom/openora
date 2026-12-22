import type { SmsAdapter, RateLimiterAdapter, IdentityReader } from '@openora/core/contracts';
import type { DrizzleService, EventBus, Auth } from '@openora/core/server';
import type { TwoFactorLockoutDeps } from './two-factor/two-factor.types.js';

export type PhoneVerificationServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  sms: SmsAdapter;
  limiter: RateLimiterAdapter;
  auth: Auth;
  identityReader: IdentityReader;
  twoFactorLockout: TwoFactorLockoutDeps;
  trustedDeviceDays: number;
};
