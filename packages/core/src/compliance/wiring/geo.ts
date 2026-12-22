import {
  ADDRESS_BLOCKLIST,
  AUDIT_WRITER,
  CACHE,
  GEO_IP_ADAPTER,
  IGAMING_CONFIG,
  MIRROR_TARGET_POLICY,
} from '@openora/core/contracts';
import { DRIZZLE, EVENT_BUS, optionalPort } from '@openora/core/server';
import { createGeoDeps } from '../service/shared/geo-deps.js';
import type { ComplianceContainer } from './shared.js';

export const geoDepsOf = (c: ComplianceContainer) =>
  createGeoDeps({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    geoIp: optionalPort(c, GEO_IP_ADAPTER),
    audit: c.get(AUDIT_WRITER),
    igaming: optionalPort(c, IGAMING_CONFIG),
    cache: c.get(CACHE),
    mirrorTargetPolicy: optionalPort(c, MIRROR_TARGET_POLICY),
    addressBlocklist: optionalPort(c, ADDRESS_BLOCKLIST),
  });
