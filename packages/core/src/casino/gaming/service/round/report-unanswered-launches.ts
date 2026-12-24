import { and, asc, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { createLogger } from '@openora/core/server';
import { UNANSWERED_LAUNCH_BATCH } from '../../contract/index.js';
import { gameRound } from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';
import type { StakedRound } from './cancel-refused-round.js';
import { fileLaunchForStaff } from './file-launch-for-staff.js';
import { markLaunchHandled } from './mark-launch-handled.js';

const logger = createLogger('gaming');

const NO_ANSWER = 'no_answer';

type LaunchCheckDeps = Pick<GamingDeps, 'drizzle' | 'walletCommands'>;

async function findUnansweredLaunches({ drizzle }: LaunchCheckDeps, startedBefore: Date) {
  const { id, currency, betAmount, stakeTransactionId } = gameRound;
  const rounds = await drizzle.db
    .select({ id, currency, betAmount, stakeTransactionId })
    .from(gameRound)
    .where(
      and(
        eq(gameRound.status, 'active'),
        isNotNull(stakeTransactionId),
        isNull(gameRound.launchHandledAt),
        lt(gameRound.startedAt, startedBefore),
      ),
    )
    .orderBy(asc(gameRound.startedAt))
    .limit(UNANSWERED_LAUNCH_BATCH);
  return rounds.flatMap(({ stakeTransactionId: stakeId, ...round }) =>
    stakeId === null ? [] : [{ ...round, stakeTransactionId: stakeId }],
  );
}

async function reportUnansweredLaunch(
  deps: LaunchCheckDeps,
  round: Omit<StakedRound, 'userId'>,
): Promise<boolean> {
  try {
    return await deps.drizzle.db.transaction(async (tx) => {
      const { marked } = await markLaunchHandled(tx, round.id);
      if (marked) {
        await fileLaunchForStaff(deps, tx, round, NO_ANSWER);
      }
      return marked;
    });
  } catch (err) {
    logger.error({ err, roundId: round.id }, 'unanswered game launch could not be filed');
    return false;
  }
}

export async function reportUnansweredLaunches(
  deps: LaunchCheckDeps,
  { startedBefore }: { startedBefore: Date },
): Promise<{ reported: number }> {
  const rounds = await findUnansweredLaunches(deps, startedBefore);
  const reported = await rounds.reduce(async (previous, round) => {
    const total = await previous;
    return total + Number(await reportUnansweredLaunch(deps, round));
  }, Promise.resolve(0));
  return { reported };
}
