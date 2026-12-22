import { requireAdmin, type AdminGuard, mapErrors, assertRateLimit } from '@openora/core/server';
import { ChatRoomNotMemberError, ChatRoomNotFoundError } from '../service/shared/shared.errors.js';
import {
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  ChatContextSendDeniedError,
} from '@openora/core/contracts';
import { getRoomMessages, getGlobalMessages } from '../service/message/get-room-messages.js';
import { sendRoomMessage, sendGlobalMessage } from '../service/message/send-room-message.js';
import { deleteOwnMessage } from '../service/message/delete-own-message.js';
import {
  listAdminRoomMessages,
  listAdminMessages,
} from '../service/message/list-admin-messages.js';
import { type ChatOs, type ChatRouterDeps, viewerId, resolveViewerId } from './shared.js';

const SEND_MESSAGE_RATE_LIMIT = {
  limit: 10,
  windowMs: 10_000,
  onUnavailable: 'allow',
} as const;

function playerMessageRoutes(os: ChatOs, { chatService, limiter }: ChatRouterDeps) {
  return {
    getRoomMessages: os.getRoomMessages.handler(({ input, context }) => {
      const viewerId = resolveViewerId(context);
      return mapErrors(
        { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError },
        () =>
          getRoomMessages(chatService, {
            roomId: input.roomId,
            limit: input.limit,
            before: input.before,
            viewerId,
          }),
      );
    }),

    sendRoomMessage: os.sendRoomMessage.handler(async ({ input, context }) => {
      const userId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_SEND, userId),
        SEND_MESSAGE_RATE_LIMIT,
      );
      return mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatContextSendDeniedError],
        },
        () =>
          sendRoomMessage(chatService, {
            userId,
            roomId: input.roomId,
            content: input.content,
            attachment: input.attachment ?? null,
            ...context.clientMeta,
          }),
      );
    }),

    deleteMessage: os.deleteMessage.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors(
        { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError },
        () => deleteOwnMessage(chatService, input.id, userId, context.clientMeta),
      );
    }),
  };
}

function globalMessageRoutes(os: ChatOs, { chatService, limiter }: ChatRouterDeps) {
  return {
    getGlobalMessages: os.getGlobalMessages.handler(({ context }) =>
      getGlobalMessages(chatService, undefined, resolveViewerId(context)),
    ),

    sendGlobalMessage: os.sendGlobalMessage.handler(async ({ input, context }) => {
      const userId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_SEND, userId),
        SEND_MESSAGE_RATE_LIMIT,
      );
      return sendGlobalMessage(chatService, {
        userId,
        content: input.content,
        attachment: input.attachment ?? null,
      });
    }),
  };
}

function adminMessageRoutes(
  os: ChatOs,
  { chatService, moderationService }: ChatRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    adminListRoomMessages: os.adminListRoomMessages
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
          listAdminRoomMessages(chatService, input),
        );
      }),

    adminListMessages: os.adminListMessages
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return listAdminMessages(chatService, input);
      }),

    adminDeleteMessage: os.adminDeleteMessage
      .use(requireAdmin(adminGuard, 'chat-moderation', 'moderate'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return moderationService.deleteMessage(input.id, userId, { ip, userAgent }, 'admin');
      }),
  };
}

export function messageRouter(os: ChatOs, deps: ChatRouterDeps, adminGuard: AdminGuard) {
  return {
    ...playerMessageRoutes(os, deps),
    ...globalMessageRoutes(os, deps),
    ...adminMessageRoutes(os, deps, adminGuard),
  };
}
