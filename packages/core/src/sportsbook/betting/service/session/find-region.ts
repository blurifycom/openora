import { readConfig } from '../config/read-config.js';
import type { SportsbookSessionDeps, Region } from './session.types.js';

export async function findRegion(
  deps: SportsbookSessionDeps,
  ipAddress: string | null,
): Promise<Region> {
  if (!deps.provider || !deps.geoCheck) {
    return { available: false, reason: 'unavailable' };
  }
  const config = await readConfig(deps.config, deps.drizzle.db);
  if (!config.enabled || config.suspended) {
    return { available: false, reason: 'unavailable' };
  }
  const geo = await deps.geoCheck.checkAccess(ipAddress);
  const countryCode = geo.countryCode?.toUpperCase() ?? null;
  if (!geo.allowed || !countryCode || config.blockedCountries.includes(countryCode)) {
    return { available: false, reason: 'geo_restricted' };
  }
  return { available: true, countryCode };
}
