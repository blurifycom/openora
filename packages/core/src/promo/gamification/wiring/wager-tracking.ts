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
import type { DrizzleTx } from '@openora/core/server';
import { raceService, raceWagerPort } from './race.js';
import { rakebackService, rakebackWagerPort } from './rakeback.js';
import { rankChallengeService, rankChallengeWagerPort } from './rank-challenge.js';
import { rankService, rankWagerPort } from './rank.js';
import type { GamificationPluginContext } from './shared.js';
import { streakService, streakWagerPort } from './streak.js';

class CompositeWagerTracking implements WagerTrackingCommands {
  constructor(private readonly consumers: readonly WagerTrackingCommands[]) {}

  async recordWager(tx: DrizzleTx, args: WagerTrackingArgs): Promise<WagerTrackingWalletCredit[]> {
    const credits: WagerTrackingWalletCredit[] = [];
    for (const consumer of this.consumers) {
      credits.push(...(await consumer.recordWager(tx, args)));
    }
    return credits;
  }

  async reverseWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.reverseWager?.(tx, args);
    }
  }

  async recordWin(tx: DrizzleTx, args: WagerWinArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.recordWin?.(tx, args);
    }
  }

  async closeRound(tx: DrizzleTx, args: WagerCloseArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.closeRound?.(tx, args);
    }
  }

  async recordSettledWager(
    tx: DrizzleTx,
    args: SettledWagerArgs,
  ): Promise<WagerTrackingWalletCredit[]> {
    const credits: WagerTrackingWalletCredit[] = [];
    for (const consumer of this.consumers) {
      credits.push(...((await consumer.recordSettledWager?.(tx, args)) ?? []));
    }
    return credits;
  }

  async reverseSettledWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.reverseSettledWager?.(tx, args);
    }
  }

  async reopenSettledWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.reopenSettledWager?.(tx, args);
    }
  }
}

export function provideWagerTracking(ctx: GamificationPluginContext) {
  ctx.provide(
    WAGER_TRACKING,
    (c) =>
      new CompositeWagerTracking([
        rankWagerPort(rankService(c)),
        rakebackWagerPort(rakebackService(c)),
        streakWagerPort(streakService(c)),
        raceWagerPort(raceService(c)),
        rankChallengeWagerPort(rankChallengeService(c)),
      ]),
  );
}
