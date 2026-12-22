import type { RankChallengeLadder } from '../../contract/index.js';
import { nameWinners } from './name-winners.js';
import { withWinners } from './with-winners.js';
import type { RankChallengeDeps } from './rank-challenge.types.js';
import { readChallengeTiers } from './read-challenge-tiers.js';

export async function getRankChallengeLadder(
  deps: RankChallengeDeps,
): Promise<RankChallengeLadder> {
  const { currency, tiers } = await readChallengeTiers(deps);
  return {
    currency,
    tiers: await nameWinners(deps.identity, await withWinners(deps.drizzle.db, tiers)),
  };
}
