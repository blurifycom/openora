import type {
  GeoIpAdapter,
  AuditWritePort,
  IgamingConfig,
  CacheAdapter,
  MirrorTargetPolicy,
  AddressBlocklist,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type EventBus } from '@openora/core/server';

export const logger = createLogger('compliance');

export type GeoDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  geoIp: GeoIpAdapter | null;
  audit: AuditWritePort;
  igaming: IgamingConfig | null;
  cache: CacheAdapter | null;
  mirrorTargetPolicy: MirrorTargetPolicy | null;
  addressBlocklist: AddressBlocklist | null;
};

export function createGeoDeps(
  drizzle: DrizzleService,
  events: EventBus,
  geoIp: GeoIpAdapter | null,
  audit: AuditWritePort,
  igaming: IgamingConfig | null = null,
  cache: CacheAdapter | null = null,
  mirrorTargetPolicy: MirrorTargetPolicy | null = null,
  addressBlocklist: AddressBlocklist | null = null,
): GeoDeps {
  return { drizzle, events, geoIp, audit, igaming, cache, mirrorTargetPolicy, addressBlocklist };
}
