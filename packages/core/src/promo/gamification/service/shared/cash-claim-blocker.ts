import type { LedgerPlayEligibilityPort, Uuid } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { claimBlockerOf } from './claim-blocker-of.js';
import type { CashClaimBlocker } from './shared.types.js';

export async function cashClaimBlocker(
  db: DrizzleDb | DrizzleTx,
  ledger: LedgerPlayEligibilityPort | undefined,
  userId: Uuid,
  { lock }: { lock: boolean },
): Promise<CashClaimBlocker | null> {
  if (!ledger) {
    return 'restricted';
  }
  return claimBlockerOf(await ledger.stateOf(userId, lock ? db : undefined));
}
