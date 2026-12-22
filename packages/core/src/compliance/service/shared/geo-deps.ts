import type {
  GeoIpAdapter,
  AuditWritePort,
  IgamingConfig,
  CacheAdapter,
  MirrorTargetPolicy,
  AddressBlocklist,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type EventBus } from '@openora/core/server';

export const geoLogger = createLogger('compliance');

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

type GeoOptionalDep = 'geoIp' | 'igaming' | 'cache' | 'mirrorTargetPolicy' | 'addressBlocklist';

export const createGeoDeps = ({
  geoIp = null,
  igaming = null,
  cache = null,
  mirrorTargetPolicy = null,
  addressBlocklist = null,
  ...deps
}: Omit<GeoDeps, GeoOptionalDep> & Partial<Pick<GeoDeps, GeoOptionalDep>>): GeoDeps => ({
  ...deps,
  geoIp,
  igaming,
  cache,
  mirrorTargetPolicy,
  addressBlocklist,
});
