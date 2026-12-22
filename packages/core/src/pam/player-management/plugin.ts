import {
  ADMIN_GUARD,
  DRIZZLE,
  EVENT_BUS,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import {
  ADMIN_GAME_REPORTING,
  AUDIT_WRITER,
  CHAT_BLOCK_READER,
  KYC_STATUS_WRITER,
  McpToolError,
  PLAYER_ACCOUNT_MANAGER_READER,
  PLAYER_ACTIVITY_TRACKER,
  WALLET_READER,
  normalizeKycStatus,
} from '@openora/core/contracts';
import { PlayerNotFoundError } from './service/player-management.errors.js';
import { countActiveSince, touchLastSeen } from './service/player-stats.service.js';
import { getPlayer } from './service/list-players.service.js';
import { createPlayerKycStatusWriter } from './service/kyc-status-writer.js';
import {
  getAccountManagerByPlayerUserId,
  type AccountManagerDeps,
} from './service/account-manager.service.js';
import { findPlayers } from './service/players-find.service.js';
import { createPlayerRouter } from './router/index.js';
import { makePlayerDeps, registerPlayerEvents } from './wiring/player-events.js';
import { playerSummaryTool, playersFindTool } from './contract/agent-tools.js';

export default {
  id: 'player-management',
  dependsOn: ['audit', 'identity'],
  requiresPorts: [WALLET_READER, CHAT_BLOCK_READER, ADMIN_GAME_REPORTING],
  register(ctx) {
    const playerDeps = registerPlayerEvents(ctx);
    let accountManagers: AccountManagerDeps | null = null;
    const accountManagerDeps = (c: TypedContainer<CoreTokenCatalog>) =>
      (accountManagers ??= {
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        audit: c.get(AUDIT_WRITER),
        adminGuard: c.get(ADMIN_GUARD),
      });

    ctx.provide(KYC_STATUS_WRITER, (c) => createPlayerKycStatusWriter({ drizzle: c.get(DRIZZLE) }));
    ctx.provide(PLAYER_ACTIVITY_TRACKER, (c) => {
      const deps = playerDeps(c);
      return {
        touchLastSeen: (userId) => touchLastSeen(deps, userId),
        countActiveSince: (since) => countActiveSince(deps, since),
      };
    });
    ctx.provide(PLAYER_ACCOUNT_MANAGER_READER, (c) => {
      const deps = accountManagerDeps(c);
      return { getByPlayerUserId: (userId) => getAccountManagerByPlayerUserId(deps, userId) };
    });
    ctx.routers.add('player', (c) =>
      createPlayerRouter({
        player: playerDeps(c),
        accountManagers: accountManagerDeps(c),
        adminGuard: c.get(ADMIN_GUARD),
        audit: c.get(AUDIT_WRITER),
      }),
    );
    ctx.mcp.tool(playerSummaryTool, (c) => {
      const deps = makePlayerDeps(c);
      return async ({ playerId }) => {
        try {
          const { id, ...detail } = await getPlayer(deps, playerId);
          return { playerId: id, ...detail, kycStatus: normalizeKycStatus(detail.kycStatus) };
        } catch (err) {
          throw err instanceof PlayerNotFoundError ? new McpToolError('player_not_found') : err;
        }
      };
    });
    ctx.mcp.tool(playersFindTool, (c) => {
      const deps = { drizzle: c.get(DRIZZLE) };
      return (input) => findPlayers(deps, input);
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
