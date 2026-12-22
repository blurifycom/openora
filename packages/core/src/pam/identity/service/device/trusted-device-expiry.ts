import { DAY_MS } from '@openora/core/contracts';

export function trustedDeviceExpiry(trustedDeviceDays: number, now = new Date()): Date {
  return new Date(now.getTime() + trustedDeviceDays * DAY_MS);
}
