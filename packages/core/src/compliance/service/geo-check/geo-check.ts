import type { GeoDeps } from '../shared/geo-deps.js';
import { decideCountryAccess } from './decide-country-access.js';
import { emitAccessBlocked } from './emit-access-blocked.js';

function emitAccessRedirected(
  deps: GeoDeps,
  ipAddress: string | null,
  { countryCode, redirectUrl }: { countryCode: string; redirectUrl: string },
) {
  deps.events.emit('compliance.geo.access_redirected', {
    countryCode,
    redirectUrl,
    ip: ipAddress,
  });
}

export async function geoCheck(deps: GeoDeps, ipAddress: string | null) {
  const { isBlacklistAdmittedByMirror, ...decision } = await decideCountryAccess(deps, ipAddress);
  if (!decision.allowed) {
    emitAccessBlocked(deps, ipAddress, decision);
  } else if (isBlacklistAdmittedByMirror && decision.countryCode && decision.redirectUrl) {
    emitAccessRedirected(deps, ipAddress, {
      countryCode: decision.countryCode,
      redirectUrl: decision.redirectUrl,
    });
  }
  return decision;
}

export async function checkAccess(deps: GeoDeps, ipAddress: string | null) {
  const result = await geoCheck(deps, ipAddress);
  return {
    allowed: result.allowed,
    countryCode: result.countryCode,
    redirectUrl: result.redirectUrl,
    reason: result.reason,
  };
}
