import type { SettledWagerArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RankDeps } from '../shared/deps.js';
import { closeRankRound } from './close-rank-round.js';

export async function recordRankSettledWager(
  deps: RankDeps,
  tx: DrizzleTx,
  args: SettledWagerArgs,
): Promise<WagerTrackingWalletCredit[]> {
  await closeRankRound(deps, tx, args);
  return [];
}
