import type { Uuid } from '@openora/core/contracts';
import type { RakebackClaimDeps } from '../shared/deps.js';
import type { RakebackClaimed } from './rakeback.types.js';
import { settleRakebackClaim } from './settle-rakeback-claim.js';

export async function claimRakeback(
  deps: RakebackClaimDeps,
  userId: Uuid,
  idempotencyKey: string,
): Promise<RakebackClaimed> {
  return deps.drizzle.db.transaction((tx) =>
    settleRakebackClaim(deps, tx, userId, idempotencyKey, 'claimed'),
  );
}
