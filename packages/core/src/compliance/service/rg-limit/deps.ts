import {
  type LoginEnforcementPort,
  type IdentityReader,
  type MailDispatchPort,
  type AuditWritePort,
  type ExchangeRateReader,
  type RgLimitLedgerPort,
  defaultResponsibleGamingConfig,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type EventBus } from '@openora/core/server';
import { createRgLimitsPublisher } from '../rg-projection/create-rg-limits-publisher.js';

export const logger = createLogger('compliance-rg');

export type RgServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  loginEnforcement: LoginEnforcementPort;
  identityReader: IdentityReader;
  mailDispatch?: MailDispatchPort | null;
  audit?: AuditWritePort | null;
  rates: ExchangeRateReader;
  pivotCurrency: string;
  walletCurrencies: readonly string[];
  limitsLedger: Pick<RgLimitLedgerPort, 'write' | 'remote'>;
  staffCanLiftCoolingOff?: boolean;
  selfExclusionReactivationDelayHours?: number;
};

export type RgDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  loginEnforcement: LoginEnforcementPort;
  identityReader: IdentityReader;
  mailDispatch: MailDispatchPort | null;
  audit: AuditWritePort | null;
  rates: ExchangeRateReader;
  pivotCurrency: string;
  walletCurrencies: ReadonlySet<string>;
  staffCanLiftCoolingOff: boolean;
  selfExclusionReactivationDelayHours: number;
  limitsPublisher: ReturnType<typeof createRgLimitsPublisher>;
};

export function createRgDeps(deps: RgServiceDeps): RgDeps {
  return {
    drizzle: deps.drizzle,
    events: deps.events,
    loginEnforcement: deps.loginEnforcement,
    identityReader: deps.identityReader,
    mailDispatch: deps.mailDispatch ?? null,
    audit: deps.audit ?? null,
    rates: deps.rates,
    pivotCurrency: deps.pivotCurrency,
    walletCurrencies: new Set(deps.walletCurrencies),
    staffCanLiftCoolingOff: deps.staffCanLiftCoolingOff ?? true,
    selfExclusionReactivationDelayHours:
      deps.selfExclusionReactivationDelayHours ??
      defaultResponsibleGamingConfig.selfExclusionReactivationDelayHours,
    limitsPublisher: createRgLimitsPublisher(deps.limitsLedger, deps.events),
  };
}
