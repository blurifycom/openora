import type { TrustedDeviceDeps } from './device.types.js';

export function getTrustedDeviceDays(deps: TrustedDeviceDeps): number {
  return deps.trustedDeviceDays;
}
