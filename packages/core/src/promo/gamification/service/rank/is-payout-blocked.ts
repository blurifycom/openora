import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RankPayoutDeps } from '../shared/deps.js';

export async function isPayoutBlocked(deps: RankPayoutDeps, userId: Uuid, tx?: DrizzleTx) {
  return (await deps.eligibility?.isRestricted(userId, tx)) ?? true;
}
