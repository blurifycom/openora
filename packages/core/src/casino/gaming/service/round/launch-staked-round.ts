import { createLogger } from '@openora/core/server';
import type { GameRoundRow } from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';
import { cancelRefusedRound, type StakedRound } from './cancel-refused-round.js';
import { INTERNAL_ROUND_PROVIDER } from './internal-round-provider.js';
import { GameLaunchRefusedError, StakeRefundFailedError } from './round.errors.js';

const logger = createLogger('gaming');

async function reportUnconfirmedLaunch(deps: GamingDeps, round: StakedRound, err: unknown) {
  const context = { roundId: round.id, transactionId: round.stakeTransactionId };
  logger.error({ err, ...context }, 'game launch unconfirmed, stake kept and round left as it is');
  try {
    await deps.drizzle.db.transaction(async (tx) =>
      deps.walletCommands.reportUnconfirmedLaunch?.(tx, {
        amount: round.betAmount,
        currency: round.currency,
        providerName: INTERNAL_ROUND_PROVIDER,
        externalRoundId: round.id,
        transactionId: round.stakeTransactionId,
        cause: err instanceof Error ? err.name : 'unknown',
      }),
    );
  } catch (reportErr) {
    logger.error({ err: reportErr, ...context }, 'unconfirmed game launch could not be filed');
  }
}

async function refundRefusedLaunch(deps: GamingDeps, round: StakedRound) {
  try {
    const { cancelled } = await cancelRefusedRound(deps, round);
    if (!cancelled) {
      throw new StakeRefundFailedError(round.id, 'the round is no longer active');
    }
  } catch (err) {
    await reportUnconfirmedLaunch(deps, round, err);
    throw err;
  }
}

export async function launchStakedRound(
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
