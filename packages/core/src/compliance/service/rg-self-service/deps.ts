import type {
  IdentityReader,
  ResponsibleGamingConfig,
  ExchangeRateReader,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type EventBus } from '@openora/core/server';
import type { RgDeps } from '../rg-limit/deps.js';
import type { RgMonitorDeps } from '../rg-monitoring/deps.js';

export const logger = createLogger('compliance-rg-self-service');

export type RgSelfServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  rg: RgDeps;
  monitoring: RgMonitorDeps;
  identityReader: IdentityReader;
  config: ResponsibleGamingConfig;
  rates: ExchangeRateReader;
};

export type RgSelfDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  rg: RgDeps;
  monitoring: RgMonitorDeps;
  identityReader: IdentityReader;
  config: ResponsibleGamingConfig;
  rates: ExchangeRateReader;
};

export function createRgSelfDeps(deps: RgSelfServiceDeps): RgSelfDeps {
  return {
    drizzle: deps.drizzle,
    events: deps.events,
    rg: deps.rg,
    monitoring: deps.monitoring,
    identityReader: deps.identityReader,
    config: deps.config,
    rates: deps.rates,
  };
}
