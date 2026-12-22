import type { RankChallengeAdminLadder } from '../../contract/index.js';
import type { RankChallengeAdminDeps } from './rank-challenge.types.js';
import { nameAdminLadder } from './name-admin-ladder.js';
import { toLadder } from './rank-challenge.mappers.js';

export async function getAdminRankChallengeLadder(
  deps: RankChallengeAdminDeps,
): Promise<RankChallengeAdminLadder> {
  return nameAdminLadder(deps, await deps.drizzle.db.transaction((tx) => toLadder(tx, 'USD')));
}
