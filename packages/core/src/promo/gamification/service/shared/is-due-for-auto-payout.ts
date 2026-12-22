import type { RgExclusionReader, Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';

export async function isDueForAutoPayout(
  exclusions: RgExclusionReader | undefined,
  userId: Uuid,
  status: string | null,
  tx?: DrizzleTx,
): Promise<boolean> {
  if (status === 'closed' || status === 'self_excluded') {
    return true;
  }
  const state = await exclusions?.getExclusionState(userId, tx);
  return state?.isSelfExcluded === true;
}
