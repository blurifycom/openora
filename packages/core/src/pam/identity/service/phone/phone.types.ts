import type {
  SmsAdapter,
  RateLimiterAdapter,
  IdentityReader,
  CacheAdapter,
  IdentityServiceOptions,
  PlayerProvisioning,
  GeoCheckCommands,
} from '@openora/core/contracts';
import type { DrizzleService, EventBus, Auth } from '@openora/core/server';
import type { TwoFactorLockoutDeps } from '../two-factor/two-factor.types.js';

export type PhoneDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  sms: SmsAdapter;
  limiter: RateLimiterAdapter;
  auth: Auth;
  cache: CacheAdapter;
  identityReader: IdentityReader;
  twoFactorLockout: TwoFactorLockoutDeps;
  trustedDeviceDays: number;
  options?: IdentityServiceOptions;
  playerProvisioning?: PlayerProvisioning;
  geoCheck?: GeoCheckCommands;
};
