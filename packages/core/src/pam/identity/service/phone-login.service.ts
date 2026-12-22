import type {
  SmsAdapter,
  RateLimiterAdapter,
  CacheAdapter,
  IdentityServiceOptions,
  PlayerProvisioning,
  GeoCheckCommands,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus, type Auth } from '@openora/core/server';

export type PhoneLoginServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  sms: SmsAdapter;
  limiter: RateLimiterAdapter;
  auth: Auth;
  cache?: CacheAdapter;
  options?: IdentityServiceOptions;
  playerProvisioning?: PlayerProvisioning;
  geoCheck?: GeoCheckCommands;
};
