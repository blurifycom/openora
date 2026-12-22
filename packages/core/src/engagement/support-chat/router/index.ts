import { implement } from '@orpc/server';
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
  mapErrors,
  type AdminGuard,
  type OssContext,
} from '@openora/core/server';
import { supportChatContract } from '../contract/index.js';
import {
  SupportChatLinkMissingError,
  SupportChatNotConfiguredError,
  SupportChatPlayerNotFoundError,
  SupportChatUnavailableError,
  SupportTicketEmailNotVerifiedError,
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
  const os = implement(supportChatContract).$context<OssContext>();

  return os.router({
    session: os.session.handler(async ({ context }) => {
      const userId = getUserId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.SUPPORT_CHAT_SESSION, userId),
        SESSION_RATE_LIMIT,
      );
      return mapErrors(
        {
          NOT_FOUND: SupportChatPlayerNotFoundError,
          SERVICE_UNAVAILABLE: [SupportChatNotConfiguredError, SupportChatUnavailableError],
          INTERNAL_SERVER_ERROR: SupportChatLinkMissingError,
        },
        async () => {
          if (!session) {
            throw new SupportChatNotConfiguredError();
          }
          return openSupportSession(session, userId, context.clientMeta);
        },
      );
    }),

    createTicket: os.createTicket.handler(async ({ input, context }) => {
      const userId = getUserId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.SUPPORT_TICKET_CREATE, userId),
        TICKET_RATE_LIMIT,
      );
      return mapErrors(
        {
          NOT_FOUND: SupportChatPlayerNotFoundError,
          FORBIDDEN: SupportTicketEmailNotVerifiedError,
          SERVICE_UNAVAILABLE: [SupportChatNotConfiguredError, SupportChatUnavailableError],
        },
        async () => {
          if (!session) {
            throw new SupportChatNotConfiguredError();
          }
          await createSupportTicket(session, userId, input, context.clientMeta);
          return { success: true as const };
        },
      );
    }),

    playerHistory: os.playerHistory.handler(async ({ input, context }) => {
      const { userId: adminId } = await adminGuard.assert(context, 'support-chat', 'view');
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.SUPPORT_CHAT_HISTORY, adminId),
        HISTORY_RATE_LIMIT,
      );
      return mapErrors(
        {
          NOT_FOUND: SupportChatPlayerNotFoundError,
          SERVICE_UNAVAILABLE: SupportHistoryNotConfiguredError,
        },
        async () => {
          if (!history) {
            throw new SupportHistoryNotConfiguredError();
          }
          return getSupportHistory(history, input.userId, input.includeResolved ?? false);
        },
      );
    }),
  });
}
