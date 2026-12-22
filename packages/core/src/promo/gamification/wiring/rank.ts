import type { PlayerRankReader, WagerTrackingCommands } from '@openora/core/contracts';
import type { DrizzleService, DrizzleTx } from '@openora/core/server';
import { closeRankRound } from '../service/rank/close-rank-round.js';
import { getRankName } from '../service/rank/get-rank-name.js';
import { recordRankSettledWager } from '../service/rank/record-rank-settled-wager.js';
import { recordRankWager } from '../service/rank/record-rank-wager.js';
import { recordRankWin } from '../service/rank/record-rank-win.js';
import { reopenRankSettledWager } from '../service/rank/reopen-rank-settled-wager.js';
import { reverseRankWager } from '../service/rank/reverse-rank-wager.js';
import type { RankDeps } from '../service/shared/deps.js';

export function rankWagerPort(deps: RankDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordRankWager(deps, tx, args),
    reverseWager: reverseRankWager,
    recordWin: (tx: DrizzleTx, args) => recordRankWin(deps, tx, args),
    recordSettledWager: (tx: DrizzleTx, args) => recordRankSettledWager(deps, tx, args),
    closeRound: (tx: DrizzleTx, args) => closeRankRound(deps, tx, args),
    reopenSettledWager: (tx: DrizzleTx, args) => reopenRankSettledWager(deps, tx, args),
  };
}

export function createPlayerRankReader(drizzle: DrizzleService): PlayerRankReader {
  return { getRankName: (userId) => getRankName({ drizzle }, userId) };
}
