import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RgSelfDeps } from '../rg-self-service/deps.js';

export function publishMyLimits(
  deps: RgSelfDeps,
  tx: DrizzleTx,
  userId: User['id'],
  options?: { loosening?: boolean },
): Promise<void> {
  return deps.rg.limitsPublisher.publish(tx, userId, options);
}
