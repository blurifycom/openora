import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';
import type { RakebackClaimDeps } from '../shared/deps.js';
import { RakebackClaimRestrictedError, RakebackAccountBlockedError } from './rakeback.errors.js';

export async function assertMayClaimRakeback(deps: RakebackClaimDeps, tx: DrizzleTx, userId: Uuid) {
  if (!deps.eligibility) {
    throw new Error('rakeback claim needs LEDGER_PLAY_ELIGIBILITY bound');
  }
  const blocker = await cashClaimBlocker(tx, deps.eligibility, userId, { lock: true });
  if (blocker === 'restricted') {
    throw new RakebackClaimRestrictedError();
  }
  if (blocker === 'account_blocked') {
    throw new RakebackAccountBlockedError();
  }
}
