import type { AdminUserDirectory, RgLimitLedgerPort } from '@openora/core/contracts';
import { createLogger, DrizzleService } from '@openora/core/server';

export const rgMonitoringLogger = createLogger('compliance-rg-monitoring');

export type RgMonitorDeps = {
  drizzle: DrizzleService;
  directory: AdminUserDirectory | null;
  ledger: Pick<RgLimitLedgerPort, 'spendFor'>;
};
