import type {
  AuditWritePort,
  LedgerPlayEligibilityPort,
  WalletReader,
  GeoCheckCommands,
  SportsbookProvider,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import type { SportsbookAvailability } from '../../contract/index.js';
import type { ConfigDeps } from '../config/config.types.js';

export type Region =
  | { available: true; countryCode: string }
  | { available: false; reason: NonNullable<SportsbookAvailability['reason']> };

export type SportsbookSessionDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  config: ConfigDeps;
  playEligibility: LedgerPlayEligibilityPort;
  walletReader: WalletReader;
  geoCheck?: GeoCheckCommands | undefined;
  provider?: SportsbookProvider | undefined;
};
