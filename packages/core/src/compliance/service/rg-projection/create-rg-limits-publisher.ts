import type { RgLimitLedgerPort, User } from '@openora/core/contracts';
import type { EventBus, DrizzleTx } from '@openora/core/server';
import type { RgLimitsPublishDeps } from './deps.js';
import { publishRgLimits } from './publish-rg-limits.js';

export function createRgLimitsPublisher(
  ledger: Pick<RgLimitLedgerPort, 'write' | 'remote'>,
  events: Pick<EventBus, 'emitInTransaction'> | null,
): {
  publish: (tx: DrizzleTx, userId: User['id'], options?: { loosening?: boolean }) => Promise<void>;
} {
  const deps: RgLimitsPublishDeps = { ledger, events };
  return { publish: (...args) => publishRgLimits(deps, ...args) };
}
