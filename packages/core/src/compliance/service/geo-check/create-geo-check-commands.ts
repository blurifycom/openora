import type { GeoCheckCommands } from '@openora/core/contracts';
import type { GeoDeps } from '../shared/geo-deps.js';
import { checkAccess } from './geo-check.js';
import { visitorGeoCheck } from './visitor-geo-check.js';

export function createGeoCheckCommands(deps: GeoDeps): GeoCheckCommands {
  return {
    checkAccess: (ipAddress) => checkAccess(deps, ipAddress),
    visitorGeoCheck: (ipAddress) => visitorGeoCheck(deps, ipAddress),
  };
}
