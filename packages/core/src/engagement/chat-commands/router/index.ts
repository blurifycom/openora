import { implement } from '@orpc/server';
import { populateContractRouterPaths } from '@orpc/contract';
import {
  assertRateLimit,
  getUserId,
  STAFF_ALLOWED,
  upstreamDownAs503,
  type OssContext,
  type AdminGuard,
} from '@openora/core/server';
import {
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  type RateLimiterAdapter,
} from '@openora/core/contracts';
import { chatCommandsContract } from '../contract/index.js';
import { type ChatCommandsService } from '../service/chat-commands.service.js';

const cc = populateContractRouterPaths({ chatCommands: chatCommandsContract }).chatCommands;

const MENTION_SEARCH_RATE_LIMIT = {
  limit: 30,
  windowMs: 10_000,
  onUnavailable: 'allow',
} as const;

export function createChatCommandsRouter(
  svc: ChatCommandsService,
  adminGuard: AdminGuard,
  limiter: RateLimiterAdapter,
) {
  const os = implement(cc)
    .$context<OssContext>()
    .use(async ({ next }) => {
      try {
        return await next();
      } catch (err) {
        throw upstreamDownAs503(err);
      }
    });

  return os.router({
    listCommands: os.listCommands.handler(() => svc.listCommands()),

    adminListCommands: os.adminListCommands.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-command', 'view');
      return svc.adminListCommands(input);
    }),

    adminUpdateCommand: os.adminUpdateCommand.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'chat-command', 'update');
      return svc.adminUpdateCommand(input, userId);
    }),

    mentionSearch: os.mentionSearch.handler(async ({ input, context }) => {
      const viewerId = getUserId(context, STAFF_ALLOWED);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_MENTION_SEARCH, viewerId),
        MENTION_SEARCH_RATE_LIMIT,
      );
      return svc.searchMentions({ ...input, viewerId });
    }),
  });
}
