import {
  MINUTE_MS,
  RATE_LIMIT_KEYS,
  makeRateLimitKey,
  type RateLimiterAdapter,
  type RateLimitKey,
} from '@openora/core/contracts';
import {
  assertRateLimit,
  getUserId,
  implementContract,
  requireAdmin,
  type AdminGuard,
} from '@openora/core/server';
import { supportChatContract } from '../contract/index.js';
import {
  SupportChatNotConfiguredError,
  SupportHistoryNotConfiguredError,
} from '../service/support-chat.errors.js';
import { openSupportSession, type SupportChatDeps } from '../service/open-session.service.js';
import { createSupportTicket } from '../service/create-ticket.service.js';
import { getSupportHistory, type SupportHistoryDeps } from '../service/support-history.service.js';

const SESSION_RATE_LIMIT = { limit: 10, windowMs: MINUTE_MS, onUnavailable: 'allow' } as const;
const TICKET_RATE_LIMIT = { limit: 5, windowMs: 10 * MINUTE_MS, onUnavailable: 'allow' } as const;
const HISTORY_RATE_LIMIT = { limit: 30, windowMs: MINUTE_MS, onUnavailable: 'allow' } as const;

export function createSupportChatRouter({
  session,
  history,
  limiter,
  adminGuard,
}: {
  session: SupportChatDeps | null;
  history: SupportHistoryDeps | null;
  limiter: RateLimiterAdapter<RateLimitKey>;
  adminGuard: AdminGuard;
}) {
  const os = implementContract(supportChatContract);

  return os.router({
    session: os.session.handler(async ({ context }) => {
      const userId = getUserId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.SUPPORT_CHAT_SESSION, userId),
        SESSION_RATE_LIMIT,
      );
      if (!session) {
        throw new SupportChatNotConfiguredError();
      }
      return openSupportSession(session, userId, context.clientMeta);
    }),

    createTicket: os.createTicket.handler(async ({ input, context }) => {
      const userId = getUserId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.SUPPORT_TICKET_CREATE, userId),
        TICKET_RATE_LIMIT,
      );
      if (!session) {
        throw new SupportChatNotConfiguredError();
      }
      await createSupportTicket(session, userId, input, context.clientMeta);
      return { success: true as const };
    }),

    playerHistory: os.playerHistory
      .use(requireAdmin(adminGuard, 'support-chat', 'view'))
      .handler(async ({ input, context }) => {
        await assertRateLimit(
          limiter,
          makeRateLimitKey(RATE_LIMIT_KEYS.SUPPORT_CHAT_HISTORY, context.admin.userId),
          HISTORY_RATE_LIMIT,
        );
        if (!history) {
          throw new SupportHistoryNotConfiguredError();
        }
        return getSupportHistory(history, input.userId, input.includeResolved ?? false);
      }),
  });
}
