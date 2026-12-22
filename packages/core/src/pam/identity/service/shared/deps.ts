import type {
  AuditWritePort,
  IdentityReader,
  MailDispatchPort,
  IdentityServiceOptions,
  RateLimiterAdapter,
  RateLimitKey,
  PlatformConfig,
  AvatarPolicy,
  PlayerProvisioning,
  GeoCheckCommands,
  CacheAdapter,
} from '@openora/core/contracts';
import {
  createAuth,
  DrizzleService,
  type EventBus,
  type SocialAuthConfig,
} from '@openora/core/server';
import type { PlayEligibilityPublisher } from '../eligibility/play-eligibility-publisher.js';
import type { SessionDeps } from '../session/session.types.js';
import type { TrustedDeviceDeps } from '../device/device.types.js';
import type { TwoFactorDeliveryService } from '../two-factor/two-factor-delivery.service.js';
import type { TwoFactorLockoutDeps } from '../two-factor/two-factor.types.js';

export type IdentityDeps = {
  auth: ReturnType<typeof createAuth>;
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  identityReader: IdentityReader;
  mailDispatch?: MailDispatchPort;
  options?: IdentityServiceOptions;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  platformConfig?: PlatformConfig;
  avatarPolicy?: AvatarPolicy;
  playerProvisioning?: PlayerProvisioning;
  geoCheck?: GeoCheckCommands;
  cache?: CacheAdapter;
  existingAccountSignUps: Set<string>;
  trustedDevices: TrustedDeviceDeps;
  twoFactorLockout: TwoFactorLockoutDeps;
  twoFactorDelivery: TwoFactorDeliveryService;
  sessions: SessionDeps;
  playEligibility: PlayEligibilityPublisher;
  social?: SocialAuthConfig;
};
