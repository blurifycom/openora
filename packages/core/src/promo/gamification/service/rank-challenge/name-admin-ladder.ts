import type { RankChallengeAdminLadder } from '../../contract/index.js';
import { nameWinners } from './name-winners.js';
import type { RankChallengeAdminDeps } from '../shared/deps.js';
import type { UnnamedLadder } from './rank-challenge.types.js';

export async function nameAdminLadder(
  deps: RankChallengeAdminDeps,
  ladder: UnnamedLadder,
): Promise<RankChallengeAdminLadder> {
  return { ...ladder, tiers: await nameWinners(deps.identity, ladder.tiers) };
}
