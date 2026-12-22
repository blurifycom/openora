import type { Uuid } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type {
  SetRankChallengeLadderInput,
  RankChallengeAdminLadder,
} from '../../contract/index.js';
import { LADDER_LOCK_KEY } from './ladder-lock-key.js';
import type { RankChallengeAdminDeps } from '../shared/deps.js';
import { nameAdminLadder } from './name-admin-ladder.js';
import { replaceChallengeLadder } from './replace-challenge-ladder.js';

export async function setRankChallengeLadder(
  deps: RankChallengeAdminDeps,
  adminId: Uuid,
  input: SetRankChallengeLadderInput,
): Promise<RankChallengeAdminLadder> {
  return nameAdminLadder(
    deps,
    await deps.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(tx, LADDER_LOCK_KEY, () =>
        replaceChallengeLadder(deps, tx, adminId, input),
      ),
    ),
  );
}
