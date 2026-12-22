import {
  AUDIT_READER,
  CACHE,
  PLAYER_RANK_READER,
  RATE_LIMITER,
  SUPPORT_HISTORY_READER,
  WALLET_READER,
} from '@openora/core/contracts';
import { ADMIN_GUARD, DRIZZLE, type CoreTokenCatalog, type Plugin } from '@openora/core/server';
import { supportChatLogger } from './service/open-session.service.js';
import { createSupportChatRouter } from './router/index.js';
import { registerSupportSync } from './wiring/sync.js';

export default {
  id: 'support-chat',
  dependsOn: ['identity', 'profile', 'compliance', 'audit'],
  requiresPorts: [WALLET_READER, PLAYER_RANK_READER],
  register(ctx) {
    const sessionDeps = registerSupportSync(ctx);

    ctx.routers.add('supportChat', (c) => {
      const session = sessionDeps(c);
      const history = c.has(SUPPORT_HISTORY_READER)
        ? {
            drizzle: c.get(DRIZZLE),
            cache: c.get(CACHE),
            reader: c.get(SUPPORT_HISTORY_READER),
            audit: c.get(AUDIT_READER),
          }
        : null;
      if (!history) {
        supportChatLogger.warn(
          'no SUPPORT_HISTORY_READER bound - /support-chat/admin/players/{userId}/history answers not configured',
        );
      }
      return createSupportChatRouter({
        session,
        history,
        limiter: c.get(RATE_LIMITER),
        adminGuard: c.get(ADMIN_GUARD),
      });
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
