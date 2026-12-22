import type { AdminUserDirectory, RgLimitLedgerPort } from '@openora/core/contracts';
import { createLogger, DrizzleService } from '@openora/core/server';

export const logger = createLogger('compliance-rg-monitoring');

export type RgMonitoringDeps = {
  drizzle: DrizzleService;
  directory?: AdminUserDirectory | null;
  ledger: Pick<RgLimitLedgerPort, 'spendFor'>;
};

export type RgMonitorDeps = {
  drizzle: DrizzleService;
  directory: AdminUserDirectory | null;
  ledger: Pick<RgLimitLedgerPort, 'spendFor'>;
};

export function createRgMonitorDeps(deps: RgMonitoringDeps): RgMonitorDeps {
  return { drizzle: deps.drizzle, directory: deps.directory ?? null, ledger: deps.ledger };
}
