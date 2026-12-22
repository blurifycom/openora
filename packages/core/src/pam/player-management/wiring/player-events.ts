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
  createCell,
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
  const bound = createCell<{ deps: PlayerDeps; jobQueue: JobQueueAdapter } | null>(null);
  const ready = () => {
    const current = bound.get();
    if (!current) {
      throw new Error('player service is not initialized');
    }
    return current;
  };

  ctx.events.on('wallet.deposit.completed', async ({ userId, transactionId }) => {
    await ready().jobQueue.enqueue(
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
      if (!(await refreshTotalDeposits(ready().deps, payload.userId))) {
        throw new Error('could not price every deposit currency');
      }
    },
  });
  ctx.events.on('compliance.kyc.underage_detected', async ({ userId }) => {
    await suspendBySystem(ready().deps, userId);
  });

  return (c: TypedContainer<CoreTokenCatalog>) => {
    const current = bound.get() ?? { deps: makePlayerDeps(c), jobQueue: c.get(JOB_QUEUE) };
    bound.set(current);
    return current.deps;
  };
}
