import type { RgLimitLedgerPort } from '@openora/core/contracts';
import { createLogger, type EventBus } from '@openora/core/server';

export const rgProjectionLogger = createLogger('compliance:rg-limits');

export type RgLimitsPublishDeps = {
  ledger: Pick<RgLimitLedgerPort, 'write' | 'remote'>;
  events: Pick<EventBus, 'emitInTransaction'> | null;
};
