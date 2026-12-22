import {
  optionalPort,
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import {
  AUDIT_WRITER,
  KYC_STATUS_WRITER,
  ADMIN_USER_DIRECTORY,
  ADMIN_GAME_REPORTING,
  CHAT_BLOCK_READER,
  SESSION_COMMANDS,
  USER_COMMANDS,
  PLAYER_ACTIVITY_TRACKER,
  PLAYER_ACCOUNT_MANAGER_READER,
  McpToolError,
  normalizeKycStatus,
  EXCHANGE_RATE_READER,
  JOB_QUEUE,
  domainEventSchemas,
  queue,
  UuidSchema,
  WALLET_READER,
  type JobQueueAdapter,
} from '@openora/core/contracts';
import * as z from 'zod';
import { PlayerNotFoundError } from './service/player-management.errors.js';
import {
  countActiveSince,
  refreshTotalDeposits,
  touchLastSeen,
} from './service/player-stats.service.js';
import { suspendBySystem } from './service/update-player.service.js';
import { getPlayer, type PlayerDeps } from './service/list-players.service.js';
import { PlayerKycStatusWriter } from './service/kyc-status-writer.js';
import {
  getAccountManagerByPlayerUserId,
  type AccountManagerDeps,
} from './service/account-manager.service.js';
import { findPlayers } from './service/players-find.service.js';
import { createPlayerRouter } from './router/index.js';
import { playerSummaryTool, playersFindTool } from './contract/agent-tools.js';

function makePlayerService(c: TypedContainer<CoreTokenCatalog>) {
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

const TOTAL_DEPOSITS_QUEUE = queue('player-total-deposits');
const TotalDepositsJobSchema = z.object({ userId: UuidSchema });

export default {
  id: 'player-management',
  dependsOn: ['audit', 'identity'],
  requiresPorts: [WALLET_READER, CHAT_BLOCK_READER, ADMIN_GAME_REPORTING],
  register(ctx) {
    let svc: PlayerDeps | null = null;
    let jobQueue: JobQueueAdapter | null = null;
    const playerService = (c: TypedContainer<CoreTokenCatalog>) => {
      jobQueue ??= c.get(JOB_QUEUE);
      return (svc ??= makePlayerService(c));
    };
    let accountManagers: AccountManagerDeps | null = null;
    const accountManagerService = (c: TypedContainer<CoreTokenCatalog>) =>
      (accountManagers ??= {
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        audit: c.get(AUDIT_WRITER),
        adminGuard: c.get(ADMIN_GUARD),
      });

    ctx.events.on('wallet.deposit.completed', async (payload) => {
      const parsed = domainEventSchemas['wallet.deposit.completed'].safeParse(payload);
      if (!parsed.success) {
        return;
      }
      if (!jobQueue) {
        throw new Error('player total deposits - job queue not bound yet');
      }
      await jobQueue.enqueue(
        TOTAL_DEPOSITS_QUEUE,
        { userId: parsed.data.userId },
        {
          idempotencyKey: `player-total-deposits:${parsed.data.transactionId}`,
          orderingKey: parsed.data.userId,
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
        if (!svc) {
          throw new Error('player service is not initialized');
        }
        if (!(await refreshTotalDeposits(svc, payload.userId))) {
          throw new Error('could not price every deposit currency');
        }
      },
    });

    ctx.events.on('compliance.kyc.underage_detected', async (payload) => {
      const { userId } = domainEventSchemas['compliance.kyc.underage_detected'].parse(payload);
      if (!svc) {
        throw new Error('player service is not initialized');
      }
      await suspendBySystem(svc, userId);
    });

    ctx.provide(KYC_STATUS_WRITER, (c) => new PlayerKycStatusWriter(c.get(DRIZZLE)));
    ctx.provide(PLAYER_ACTIVITY_TRACKER, (c) => {
      const deps = playerService(c);
      return {
        touchLastSeen: (userId) => touchLastSeen(deps, userId),
        countActiveSince: (since) => countActiveSince(deps, since),
      };
    });
    ctx.provide(PLAYER_ACCOUNT_MANAGER_READER, (c) => {
      const deps = accountManagerService(c);
      return { getByPlayerUserId: (userId) => getAccountManagerByPlayerUserId(deps, userId) };
    });
    ctx.routers.add('player', (c) =>
      createPlayerRouter({
        player: playerService(c),
        accountManagers: accountManagerService(c),
        adminGuard: c.get(ADMIN_GUARD),
        audit: c.get(AUDIT_WRITER),
      }),
    );
    ctx.mcp.tool(playerSummaryTool, (c) => {
      const players = makePlayerService(c);
      return async ({ playerId }) => {
        try {
          const { id, ...detail } = await getPlayer(players, playerId);
          return { playerId: id, ...detail, kycStatus: normalizeKycStatus(detail.kycStatus) };
        } catch (err) {
          throw err instanceof PlayerNotFoundError ? new McpToolError('player_not_found') : err;
        }
      };
    });
    ctx.mcp.tool(playersFindTool, (c) => {
      const players = { drizzle: c.get(DRIZZLE) };
      return (input) => findPlayers(players, input);
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
