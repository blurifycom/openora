import {
  ADMIN_GAME_REPORTING,
  ADMIN_USER_DIRECTORY,
  CHAT_BLOCK_READER,
  EXCHANGE_RATE_READER,
  JOB_QUEUE,
  SESSION_COMMANDS,
  USER_COMMANDS,
  UuidSchema,
  WALLET_READER,
  queue,
  type JobQueueAdapter,
} from '@openora/core/contracts';
import {
  DRIZZLE,
  EVENT_BUS,
  optionalPort,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import * as z from 'zod';
import type { PlayerDeps } from '../service/list-players.service.js';
import { refreshTotalDeposits } from '../service/player-stats.service.js';
import { suspendBySystem } from '../service/update-player.service.js';

const TOTAL_DEPOSITS_QUEUE = queue('player-total-deposits');
const TotalDepositsJobSchema = z.object({ userId: UuidSchema });

export function makePlayerDeps(c: TypedContainer<CoreTokenCatalog>): PlayerDeps {
  return {
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    userDirectory: c.get(ADMIN_USER_DIRECTORY),
    gameReporting: c.get(ADMIN_GAME_REPORTING),
    blockReader: c.get(CHAT_BLOCK_READER),
    sessionCommands: c.get(SESSION_COMMANDS),
    userCommands: c.get(USER_COMMANDS),
    walletReader: c.get(WALLET_READER),
    rates: optionalPort(c, EXCHANGE_RATE_READER),
  };
}

export function registerPlayerEvents(ctx: Parameters<Plugin<CoreTokenCatalog>['register']>[0]) {
  let deps: PlayerDeps | null = null;
  let jobQueue: JobQueueAdapter | null = null;
  const boundDeps = () => {
    if (!deps) {
      throw new Error('player service is not initialized');
    }
    return deps;
  };

  ctx.events.on('wallet.deposit.completed', async ({ userId, transactionId }) => {
    if (!jobQueue) {
      throw new Error('player total deposits - job queue not bound yet');
    }
    await jobQueue.enqueue(
      TOTAL_DEPOSITS_QUEUE,
      { userId },
      {
        idempotencyKey: `player-total-deposits:${transactionId}`,
        orderingKey: userId,
        attempts: 10,
        backoff: { type: 'exponential', delayMs: 1_000 },
      },
    );
  });
  ctx.jobs.worker({
    queue: TOTAL_DEPOSITS_QUEUE,
    schema: TotalDepositsJobSchema,
    options: { serializeByOrderingKey: true },
    handler: async ({ payload }) => {
      if (!(await refreshTotalDeposits(boundDeps(), payload.userId))) {
        throw new Error('could not price every deposit currency');
      }
    },
  });
  ctx.events.on('compliance.kyc.underage_detected', async ({ userId }) => {
    await suspendBySystem(boundDeps(), userId);
  });

  return (c: TypedContainer<CoreTokenCatalog>) => {
    jobQueue ??= c.get(JOB_QUEUE);
    return (deps ??= makePlayerDeps(c));
  };
}
