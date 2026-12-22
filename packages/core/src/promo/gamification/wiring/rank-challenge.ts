import type { WagerTrackingCommands } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { recordChallengeWager } from '../service/rank-challenge/record-challenge-wager.js';
import type { RankChallengeDeps } from '../service/shared/deps.js';

export function rankChallengeWagerPort(deps: RankChallengeDeps): WagerTrackingCommands {
  return { recordWager: (tx: DrizzleTx, args) => recordChallengeWager(deps, tx, args) };
}
