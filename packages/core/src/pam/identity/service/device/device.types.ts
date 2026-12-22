import type { IdentityReader } from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';

export type TrustedDeviceItem = {
  id: string;
  label: string;
  ipAddress: string | null;
  browser: string | null;
  os: string | null;
  lastUsedAt: string;
  expiresAt: string;
  isCurrent: boolean;
};

export type TrustedDeviceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  identityReader: IdentityReader;
  trustedDeviceDays: number;
};
