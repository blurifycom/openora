import {
  WAGER_TRACKING,
  type SettledWagerArgs,
  type WagerCloseArgs,
  type WagerReversalArgs,
  type WagerTrackingArgs,
  type WagerTrackingCommands,
  type WagerTrackingWalletCredit,
  type WagerWinArgs,
} from '@openora/core/contracts';
import { type DrizzleTx, mapConcurrent } from '@openora/core/server';
import { raceService, raceWagerPort } from './race.js';
import { rakebackService, rakebackWagerPort } from './rakeback.js';
import { rankChallengeService, rankChallengeWagerPort } from './rank-challenge.js';
import { rankService, rankWagerPort } from './rank.js';
import type { GamificationPluginContext } from './shared.js';
import { streakService, streakWagerPort } from './streak.js';

type CompositeWagerTrackingDeps = {
  consumers: readonly WagerTrackingCommands[];
};

async function recordWager(
  deps: CompositeWagerTrackingDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
): Promise<WagerTrackingWalletCredit[]> {
  const credits = await mapConcurrent(deps.consumers, 1, (consumer) =>
    consumer.recordWager(tx, args),
  );
  return credits.flat();
}

async function reverseWager(
  deps: CompositeWagerTrackingDeps,
  tx: DrizzleTx,
  args: WagerReversalArgs,
): Promise<void> {
  for (const consumer of deps.consumers) {
    await consumer.reverseWager?.(tx, args);
  }
}

async function recordWin(
  deps: CompositeWagerTrackingDeps,
  tx: DrizzleTx,
  args: WagerWinArgs,
): Promise<void> {
  for (const consumer of deps.consumers) {
    await consumer.recordWin?.(tx, args);
  }
}

async function closeRound(
  deps: CompositeWagerTrackingDeps,
  tx: DrizzleTx,
  args: WagerCloseArgs,
): Promise<void> {
  for (const consumer of deps.consumers) {
    await consumer.closeRound?.(tx, args);
  }
}

async function recordSettledWager(
  deps: CompositeWagerTrackingDeps,
  tx: DrizzleTx,
  args: SettledWagerArgs,
): Promise<WagerTrackingWalletCredit[]> {
  const credits = await mapConcurrent(
    deps.consumers,
    1,
    async (consumer) => (await consumer.recordSettledWager?.(tx, args)) ?? [],
  );
  return credits.flat();
}

async function reverseSettledWager(
  deps: CompositeWagerTrackingDeps,
  tx: DrizzleTx,
  args: WagerReversalArgs,
): Promise<void> {
  for (const consumer of deps.consumers) {
    await consumer.reverseSettledWager?.(tx, args);
  }
}

async function reopenSettledWager(
  deps: CompositeWagerTrackingDeps,
  tx: DrizzleTx,
  args: WagerReversalArgs,
): Promise<void> {
  for (const consumer of deps.consumers) {
    await consumer.reopenSettledWager?.(tx, args);
  }
}

function createCompositeWagerTracking(deps: CompositeWagerTrackingDeps) {
  return {
    recordWager: (tx: DrizzleTx, args: WagerTrackingArgs) => recordWager(deps, tx, args),
    reverseWager: (tx: DrizzleTx, args: WagerReversalArgs) => reverseWager(deps, tx, args),
    recordWin: (tx: DrizzleTx, args: WagerWinArgs) => recordWin(deps, tx, args),
    closeRound: (tx: DrizzleTx, args: WagerCloseArgs) => closeRound(deps, tx, args),
    recordSettledWager: (tx: DrizzleTx, args: SettledWagerArgs) =>
      recordSettledWager(deps, tx, args),
    reverseSettledWager: (tx: DrizzleTx, args: WagerReversalArgs) =>
      reverseSettledWager(deps, tx, args),
    reopenSettledWager: (tx: DrizzleTx, args: WagerReversalArgs) =>
      reopenSettledWager(deps, tx, args),
  } satisfies WagerTrackingCommands;
}

export function provideWagerTracking(ctx: GamificationPluginContext) {
  ctx.provide(WAGER_TRACKING, (c) =>
    createCompositeWagerTracking({
      consumers: [
        rankWagerPort(rankService(c)),
        rakebackWagerPort(rakebackService(c)),
        streakWagerPort(streakService(c)),
        raceWagerPort(raceService(c)),
        rankChallengeWagerPort(rankChallengeService(c)),
      ],
    }),
  );
}
