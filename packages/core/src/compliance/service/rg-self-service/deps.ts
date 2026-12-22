import type {
  IdentityReader,
  ResponsibleGamingConfig,
  ExchangeRateReader,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type EventBus } from '@openora/core/server';
import type { RgDeps } from '../rg-limit/deps.js';
import type { RgMonitorDeps } from '../rg-monitoring/deps.js';

export const rgSelfServiceLogger = createLogger('compliance-rg-self-service');

export type RgSelfDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  rg: RgDeps;
  monitoring: RgMonitorDeps;
  identityReader: IdentityReader;
  config: ResponsibleGamingConfig;
  rates: ExchangeRateReader;
};
