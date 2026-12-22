import {
  type AuditWritePort,
  type WalletTurnoverConfig,
  type ExchangeRateReader,
  isTurnoverEnabled,
} from '@openora/core/contracts';
import {
  type DrizzleService,
  type EventBus,
  createLogger,
  type DrizzleDb,
} from '@openora/core/server';

export type TurnoverServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  config: WalletTurnoverConfig;
  pivotCurrency: string;
  rates?: ExchangeRateReader;
  logger?: ReturnType<typeof createLogger>;
};

export type WalletTurnoverDeps = {
  deps: TurnoverServiceDeps;
  logger: ReturnType<typeof createLogger>;
};

export function createTurnoverDeps(deps: TurnoverServiceDeps): WalletTurnoverDeps {
  return { deps, logger: deps.logger ?? createLogger('wallet') };
}

export function turnoverOn(deps: WalletTurnoverDeps): boolean {
  return isTurnoverEnabled(deps.deps.config);
}

export function turnoverDb(deps: WalletTurnoverDeps, tx?: unknown): DrizzleDb {
  return tx === undefined ? deps.deps.drizzle.db : (tx as DrizzleDb);
}
