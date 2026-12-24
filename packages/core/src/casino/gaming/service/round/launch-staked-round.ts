import { createLogger } from '@openora/core/server';
import type { GameRoundRow } from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';
import { cancelRefusedRound, type StakedRound } from './cancel-refused-round.js';
import { fileLaunchForStaff } from './file-launch-for-staff.js';
import { markLaunchHandled } from './mark-launch-handled.js';
import { GameLaunchRefusedError, StakeRefundFailedError } from './round.errors.js';

const logger = createLogger('gaming');

async function reportUnconfirmedLaunch(deps: GamingDeps, round: StakedRound, err: unknown) {
  const context = { roundId: round.id, transactionId: round.stakeTransactionId };
  logger.error({ err, ...context }, 'game launch unconfirmed, stake kept and round left as it is');
  try {
    await deps.drizzle.db.transaction(async (tx) => {
      await markLaunchHandled(tx, round.id);
      await fileLaunchForStaff(deps, tx, round, err instanceof Error ? err.name : 'unknown');
    });
  } catch (reportErr) {
    logger.error({ err: reportErr, ...context }, 'unconfirmed game launch could not be filed');
  }
}

async function confirmLaunch(deps: GamingDeps, roundId: GameRoundRow['id']) {
  try {
    await markLaunchHandled(deps.drizzle.db, roundId);
  } catch (err) {
    logger.error({ err, roundId }, 'confirmed game launch could not be marked');
  }
}

async function refundRefusedLaunch(deps: GamingDeps, round: StakedRound) {
  try {
    const { cancelled } = await cancelRefusedRound(deps, round);
    if (!cancelled) {
      throw new StakeRefundFailedError(
        round.id,
        'the round has ended or is already filed for staff',
      );
    }
  } catch (err) {
    await reportUnconfirmedLaunch(deps, round, err);
    throw err;
  }
}

async function launchOrCompensate(
  deps: GamingDeps,
  round: StakedRound & Pick<GameRoundRow, 'gameId'>,
) {
  try {
    return await deps.provider.launchGame(round.gameId, round.userId, round.currency);
  } catch (err) {
    if (err instanceof GameLaunchRefusedError) {
      await refundRefusedLaunch(deps, round);
    } else {
      await reportUnconfirmedLaunch(deps, round, err);
    }
    throw err;
  }
}

export async function launchStakedRound(
  deps: GamingDeps,
  round: StakedRound & Pick<GameRoundRow, 'gameId'>,
) {
  const launch = await launchOrCompensate(deps, round);
  await confirmLaunch(deps, round.id);
  return launch;
}
