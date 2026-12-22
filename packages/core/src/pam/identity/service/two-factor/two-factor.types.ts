import type { IdentityReader, AdminSecurityConfig } from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';

export type TwoFactorLockoutDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  identityReader: IdentityReader;
  config: AdminSecurityConfig['twoFactorLockout'];
};
