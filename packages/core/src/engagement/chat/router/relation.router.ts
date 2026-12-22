import { requireAdmin, type AdminGuard } from '@openora/core/server';
import {
  listBlockedUsers,
  blockUser,
  unblockUser,
  adminListBlockedUsers,
} from '../service/relation/block-user.js';
import {
  listIgnoredUsers,
  ignoreUser,
  unignoreUser,
  adminListIgnoredUsers,
} from '../service/relation/ignore-user.js';
import { type ChatOs, type ChatRouterDeps, viewerId } from './shared.js';

export function relationRouter(
  os: ChatOs,
  { chatService }: ChatRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    listBlockedUsers: os.listBlockedUsers.handler(({ input, context }) =>
      listBlockedUsers(chatService, { blockerId: viewerId(context), ...input }),
    ),

    blockUser: os.blockUser.handler(({ input, context }) => {
      const userId = viewerId(context);
      return blockUser(chatService, userId, input.blockedId, context.clientMeta);
    }),

    unblockUser: os.unblockUser.handler(({ input, context }) => {
      return unblockUser(chatService, viewerId(context), input.blockedId, context.clientMeta);
    }),

    listIgnoredUsers: os.listIgnoredUsers.handler(({ input, context }) =>
      listIgnoredUsers(chatService, { ignorerId: viewerId(context), ...input }),
    ),

    ignoreUser: os.ignoreUser.handler(({ input, context }) => {
      const userId = viewerId(context);
      return ignoreUser(chatService, userId, input.ignoredId, context.clientMeta);
    }),

    unignoreUser: os.unignoreUser.handler(({ input, context }) => {
      return unignoreUser(chatService, viewerId(context), input.ignoredId, context.clientMeta);
    }),

    adminListBlockedUsers: os.adminListBlockedUsers
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return adminListBlockedUsers(chatService, input);
      }),

    adminListIgnoredUsers: os.adminListIgnoredUsers
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return adminListIgnoredUsers(chatService, input);
      }),
  };
}
