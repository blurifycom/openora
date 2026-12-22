import type { LedgerPlayEligibilityPort, RgExclusionReader, Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';

export async function isDueForAutoPayoutLocked(
  tx: DrizzleTx,
  ledger: LedgerPlayEligibilityPort | undefined,
  exclusions: RgExclusionReader | undefined,
  userId: Uuid,
): Promise<boolean> {
  const exclusion = await exclusions?.getExclusionState(userId, tx);
  const state = (await ledger?.stateOf(userId, tx)) ?? null;
  return (
    state?.status === 'closed' ||
    state?.status === 'self_excluded' ||
    exclusion?.isSelfExcluded === true
  );
}
