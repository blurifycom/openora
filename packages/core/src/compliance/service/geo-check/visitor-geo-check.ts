import { HOUR_MS } from '@openora/core/contracts';
import type { GeoDeps } from '../shared/geo-deps.js';
import { decideCountryAccess } from './decide-country-access.js';
import { emitAccessBlocked } from './emit-access-blocked.js';

const VISITOR_GEO_BLOCK_AUDIT_WINDOW_MS = HOUR_MS;

export async function visitorGeoCheck(deps: GeoDeps, ipAddress: string | null) {
  const { isBlacklistAdmittedByMirror: _admittedByMirror, ...decision } = await decideCountryAccess(
    deps,
    ipAddress,
  );
  if (!decision.allowed && (await isFirstVisitorBlockInWindow(deps, ipAddress, decision))) {
    emitAccessBlocked(deps, ipAddress, decision);
  }
  return decision;
}

async function isFirstVisitorBlockInWindow(
  deps: GeoDeps,
  ipAddress: string | null,
  { countryCode, reason }: { countryCode: string | null; reason: string },
) {
  if (!deps.cache) {
    return true;
  }
  try {
    return await deps.cache.setIfAbsent(
      `geo-check-audit:${ipAddress ?? 'unknown'}:${countryCode ?? 'unresolved'}:${reason}`,
      true,
      { ttlMs: VISITOR_GEO_BLOCK_AUDIT_WINDOW_MS },
    );
  } catch {
    return true;
  }
}
