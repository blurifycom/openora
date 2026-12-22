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

export const rgLogger = createLogger('compliance-rg');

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

type RgDepsInput = Omit<RgDeps, 'walletCurrencies' | 'limitsPublisher' | RgDefaultedDep> &
  Partial<Pick<RgDeps, RgDefaultedDep>> & {
    walletCurrencies: readonly string[];
    limitsLedger: Pick<RgLimitLedgerPort, 'write' | 'remote'>;
  };

type RgDefaultedDep =
  | 'mailDispatch'
  | 'audit'
  | 'staffCanLiftCoolingOff'
  | 'selfExclusionReactivationDelayHours';

export const createRgDeps = ({
  mailDispatch = null,
  audit = null,
  staffCanLiftCoolingOff = true,
  selfExclusionReactivationDelayHours = defaultResponsibleGamingConfig.selfExclusionReactivationDelayHours,
  walletCurrencies,
  limitsLedger,
  ...deps
}: RgDepsInput): RgDeps => ({
  ...deps,
  mailDispatch,
  audit,
  staffCanLiftCoolingOff,
  selfExclusionReactivationDelayHours,
  walletCurrencies: new Set(walletCurrencies),
  limitsPublisher: createRgLimitsPublisher(limitsLedger, deps.events),
});
