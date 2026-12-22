import type { IdentityReader } from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';

export type TrustedDeviceServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  identityReader: IdentityReader;
  trustedDeviceDays: number;
};
