import type { WagerTrackingCommands } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { recordRaceSettledWager } from '../service/race/record-race-settled-wager.js';
import { recordRaceWager } from '../service/race/record-race-wager.js';
import { reverseRaceSettledWager } from '../service/race/reverse-race-settled-wager.js';
import { reverseRaceWager } from '../service/race/reverse-race-wager.js';
import type { RaceDeps } from '../service/shared/deps.js';

export function raceWagerPort(deps: RaceDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordRaceWager(deps, tx, args),
    recordSettledWager: (tx: DrizzleTx, args) => recordRaceSettledWager(deps, tx, args),
    reverseSettledWager: reverseRaceSettledWager,
    reverseWager: reverseRaceWager,
  };
}
