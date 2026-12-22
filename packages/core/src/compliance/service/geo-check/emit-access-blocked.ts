import type { GeoDeps } from '../shared/geo-deps.js';

export function emitAccessBlocked(
  deps: GeoDeps,
  ipAddress: string | null,
  { countryCode, reason }: { countryCode: string | null; reason: string },
) {
  deps.events.emit('compliance.geo.access_blocked', { countryCode, reason, ip: ipAddress });
}
