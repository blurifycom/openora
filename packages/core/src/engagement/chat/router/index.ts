import {
  ChatRoomNotModeratorError,
  ChatRoomSelfModerationError,
  ChatRoomLastModeratorError,
  ChatRoomOwnerCannotLeaveError,
  ChatRoomJoinCodeNotFoundError,
  ChatRoomBannedError,
  ChatRoomNotMemberError,
  ChatMessageNotFoundError,
  ChatPlayerMutedError,
  ChatPlayerBannedError,
  ChatAdminPrivateRoomModerationError,
  ChatRoomInviteOnlyError,
  ChatRoomLockedError,
  ChatRoomNotFoundError,
  ChatSystemMessageProtectedError,
} from '../service/shared/shared.errors.js';
import { randomUUID } from 'node:crypto';
import { implement } from '@orpc/server';
import { populateContractRouterPaths } from '@orpc/contract';
import {
  mapErrors,
  createEventStreamGenerator,
  getUserId,
  STAFF_ALLOWED,
  AdminGuard,
  assertRateLimit,
  upstreamDownAs503,
  throwIfSessionUnavailable,
  type OssContext,
} from '@openora/core/server';
import {
  ACCESS_REVOKED_SIGNAL,
  GLOBAL_CHAT_ROOM_ID,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  chatChannel,
  ChatContextSendDeniedError,
  type ChatModeration,
  type RateLimiterAdapter,
  type RealtimeClientAuthorizer,
} from '@openora/core/contracts';
import {
  chatContract,
  type ChatMessage,
  type ChatRoom,
  type ChatRoomStreamEvent,
} from '../contract/index.js';
import {
  ChatRoomOwnershipError,
  ChatRoomLimitReachedError,
  ChatRoomProtectedError,
  ChatRoomSlugConflictError,
  ChatRoomRuleNotFoundError,
} from '../service/room/room.errors.js';
import {
  ChatMessageBlockedError,
  ChatAttachmentRejectedError,
} from '../service/message/message.errors.js';
import { ChatSelfBlockError, ChatSelfIgnoreError } from '../service/relation/relation.errors.js';
import { verifyChannelAccess } from '../service/access/verify-room-access.js';
import { subscribeRoom, subscribeSignals } from '../service/stream/subscribe-room.js';
import { listRooms, listModeratedRooms, getRoom } from '../service/room/list-rooms.js';
import { getRoomMessages, getGlobalMessages } from '../service/message/get-room-messages.js';
import { sendRoomMessage, sendGlobalMessage } from '../service/message/send-room-message.js';
import { deleteOwnMessage } from '../service/message/delete-own-message.js';
import {
  listAdminRoomMessages,
  listAdminMessages,
} from '../service/message/list-admin-messages.js';
import {
  getOnlineCount,
  listRoomUsers,
  listRoomBlockedUsers,
  listRoomMembers,
} from '../service/membership/list-room-users.js';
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
import {
  createPrivateRoom,
  deletePrivateRoom,
  updatePrivateRoom,
} from '../service/room/create-private-room.js';
import {
  listRoomRules,
  createRoomRule,
  deleteRoomRule,
  adminCreateRoomRule,
  adminDeleteRoomRule,
} from '../service/room/create-room-rule.js';
import { updateRoomRule, adminUpdateRoomRule } from '../service/room/update-room-rule.js';
import {
  getRoomConfiguration,
  updateRoomConfiguration,
  adminUpdateRoomConfiguration,
} from '../service/room/get-room-configuration.js';
import { createRoom, updateRoom, deleteRoom } from '../service/room/create-room.js';
import { listAdminRooms } from '../service/room/list-admin-rooms.js';
import { type ChatDeps, type MembershipDeps } from '../service/shared/deps.js';

import { joinRoom, joinPublicRoom, adminJoinRoom } from '../service/membership/join-room.js';
import { leaveRoom, removeRoomMember } from '../service/membership/leave-room.js';
import { setMemberRole } from '../service/membership/set-member-role.js';
import { inviteToRoom } from '../service/membership/invite-to-room.js';
import {
  searchRoomInviteCandidates,
  getRoomInviteStatuses,
  listMyRoomInvites,
} from '../service/membership/list-my-room-invites.js';
import { acceptRoomInvite, declineRoomInvite } from '../service/membership/accept-room-invite.js';
import { type RoomInviteDeps } from '../service/membership/room-invite-deps.js';
import {
  ChatRoomInviteForbiddenError,
  ChatRoomInviteNotFoundError,
  ChatRoomInvitePendingError,
  ChatRoomInviteSelfError,
  ChatRoomInviteeAlreadyMemberError,
  ChatRoomInviteeBannedError,
  ChatRoomInviteeNotPlayerError,
  ChatRoomInviterBlockedError,
} from '../service/membership/membership.errors.js';
import { banMember, unbanMember, type RoomBanDeps } from '../service/moderation/ban-member.js';
import {
  muteRoomMember,
  unmuteRoomMember,
  type RoomMuteDeps,
} from '../service/moderation/mute-room-member.js';
import {
  listRoomRestrictions,
  type RoomRestrictionDeps,
} from '../service/moderation/list-room-restrictions.js';

const MODERATION_TARGET_ERRORS = {
  NOT_FOUND: ChatRoomNotFoundError,
  BAD_REQUEST: ChatAdminPrivateRoomModerationError,
};

const chat = populateContractRouterPaths({ chat: chatContract }).chat;

const JOIN_ROOM_RATE_LIMIT = {
  limit: 5,
  windowMs: 15 * 60 * 1_000,
  onUnavailable: 'deny',
} as const;

const ROOM_INVITE_RATE_LIMIT = {
  limit: 30,
  windowMs: 15 * 60 * 1_000,
  onUnavailable: 'deny',
} as const;

const ROOM_INVITE_LOOKUP_RATE_LIMIT = {
  limit: 120,
  windowMs: 60 * 1_000,
  onUnavailable: 'deny',
} as const;

const SEND_MESSAGE_RATE_LIMIT = {
  limit: 10,
  windowMs: 10_000,
  onUnavailable: 'allow',
} as const;

const viewerId = (context: unknown) => getUserId(context, STAFF_ALLOWED);

function resolveViewerId(context: OssContext) {
  throwIfSessionUnavailable(context);
  return context.auth?.userId;
}

function isAccessRevoked(event: ChatRoomStreamEvent) {
  return event.type === 'signal' && event.signal.name === ACCESS_REVOKED_SIGNAL;
}

async function* messagesOf(
  events: AsyncGenerator<ChatRoomStreamEvent>,
): AsyncGenerator<ChatMessage> {
  for await (const event of events) {
    if (event.type === 'message') {
      yield event.message;
    }
  }
}

export function createChatRouter({
  chatService,
  membershipService,
  inviteService,
  roomBanService,
  roomMuteService,
  restrictionService,
  moderationService,
  authorizer,
  adminGuard,
  limiter,
}: {
  chatService: ChatDeps;
  membershipService: MembershipDeps;
  inviteService: RoomInviteDeps;
  roomBanService: RoomBanDeps;
  roomMuteService: RoomMuteDeps;
  restrictionService: RoomRestrictionDeps;
  moderationService: ChatModeration;
  authorizer: RealtimeClientAuthorizer;
  adminGuard: AdminGuard;
  limiter: RateLimiterAdapter;
}) {
  const os = implement(chat)
    .$context<OssContext>()
    .use(async ({ next }) => {
      try {
        return await next();
      } catch (err) {
        throw upstreamDownAs503(err);
      }
    });

  const authorizeChannel = (input: { roomId?: ChatRoom['id'] | null }, context: OssContext) =>
    mapErrors(
      {
        NOT_FOUND: ChatRoomNotFoundError,
        FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerBannedError],
      },
      () => verifyChannelAccess(chatService, input.roomId ?? null, resolveViewerId(context)),
    );

  const openRoomStream = async (
    input: { roomId?: ChatRoom['id'] | null },
    context: OssContext,
    signal: AbortSignal | undefined,
  ) => {
    const roomId = await authorizeChannel(input, context);
    return createEventStreamGenerator<ChatRoomStreamEvent>(
      (push) => subscribeRoom(chatService, roomId, push, resolveViewerId(context)),
      {
        signal,
        endAfter: isAccessRevoked,
        ready: async () => {
          await authorizeChannel(input, context);
        },
      },
    );
  };

  const assertChatModerator = async (context: OssContext) => {
    const { userId, ip, userAgent } = await adminGuard.assert(
      context,
      'chat-moderation',
      'moderate',
    );
    return { actorId: userId, ip, userAgent };
  };

  return os.router({
    listRooms: os.listRooms.handler(({ context }) => {
      return listRooms(chatService, resolveViewerId(context));
    }),

    listModeratedRooms: os.listModeratedRooms.handler(({ input, context }) =>
      listModeratedRooms(chatService, { ...input, viewerId: viewerId(context) }),
    ),

    getRoomMessages: os.getRoomMessages.handler(({ input, context }) => {
      const viewerId = resolveViewerId(context);
      return mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerMutedError, ChatPlayerBannedError],
        },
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
          FORBIDDEN: [
            ChatRoomNotMemberError,
            ChatPlayerMutedError,
            ChatPlayerBannedError,
            ChatContextSendDeniedError,
          ],
          BAD_REQUEST: [ChatMessageBlockedError, ChatAttachmentRejectedError],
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
        {
          NOT_FOUND: [ChatMessageNotFoundError, ChatRoomNotFoundError],
          FORBIDDEN: [
            ChatRoomNotMemberError,
            ChatRoomNotModeratorError,
            ChatSystemMessageProtectedError,
          ],
        },
        () => deleteOwnMessage(chatService, input.id, userId, context.clientMeta),
      );
    }),

    adminListRoomMessages: os.adminListRoomMessages.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        listAdminRoomMessages(chatService, input),
      );
    }),

    adminListMessages: os.adminListMessages.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return listAdminMessages(chatService, input);
    }),

    adminDeleteMessage: os.adminDeleteMessage.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'chat-moderation',
        'moderate',
      );
      return mapErrors({ NOT_FOUND: ChatMessageNotFoundError }, () =>
        moderationService.deleteMessage(input.id, userId, { ip, userAgent }, 'admin'),
      );
    }),

    getGlobalMessages: os.getGlobalMessages.handler(({ context }) =>
      mapErrors({ FORBIDDEN: ChatPlayerBannedError }, () =>
        getGlobalMessages(chatService, undefined, resolveViewerId(context)),
      ),
    ),

    sendGlobalMessage: os.sendGlobalMessage.handler(async ({ input, context }) => {
      const userId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_SEND, userId),
        SEND_MESSAGE_RATE_LIMIT,
      );
      return mapErrors(
        {
          BAD_REQUEST: [ChatMessageBlockedError, ChatAttachmentRejectedError],
          FORBIDDEN: [ChatPlayerMutedError, ChatPlayerBannedError],
        },
        () =>
          sendGlobalMessage(chatService, {
            userId,
            content: input.content,
            attachment: input.attachment ?? null,
          }),
      );
    }),

    getConnection: os.getConnection.handler(async ({ input, context }) => {
      context.resHeaders?.set('cache-control', 'no-store');
      const viewerId = resolveViewerId(context);
      if (!viewerId) {
        const anonymousId = `anonymous:${randomUUID()}`;
        return authorizer.issueGrant({
          userId: anonymousId,
          clientId: anonymousId,
          channels: [chatChannel(null)],
        });
      }
      const rooms = await listRooms(chatService, viewerId);
      const globalRoom = rooms.find((room) => room.slug === GLOBAL_CHAT_ROOM_ID);
      const channels = [
        ...(globalRoom && !globalRoom.isBanned ? [chatChannel(null)] : []),
        ...rooms
          .filter((room) => room.slug !== GLOBAL_CHAT_ROOM_ID && !room.isBanned)
          .map((room) => chatChannel(room.id)),
      ];
      return authorizer.issueGrant({
        userId: viewerId,
        clientId: input.clientId ? `${viewerId}:${input.clientId}` : viewerId,
        channels,
      });
    }),

    streamRoom: os.streamRoom.handler(({ input, signal, context }) =>
      openRoomStream(input, context, signal),
    ),

    // oxlint-disable-next-line typescript/no-deprecated
    streamMessages: os.streamMessages.handler(async ({ input, signal, context }) =>
      messagesOf(await openRoomStream(input, context, signal)),
    ),

    // oxlint-disable-next-line typescript/no-deprecated
    streamSignals: os.streamSignals.handler(async ({ input, signal, context }) => {
      const roomId = await authorizeChannel(input, context);
      return createEventStreamGenerator(
        (push) => subscribeSignals(chatService, roomId, push, resolveViewerId(context)),
        {
          signal,
          endAfter: (event) => event.name === ACCESS_REVOKED_SIGNAL,
          ready: async () => {
            await authorizeChannel(input, context);
          },
        },
      );
    }),

    getOnlineCount: os.getOnlineCount.handler(async ({ input, context }) =>
      getOnlineCount(chatService, await authorizeChannel(input, context)),
    ),

    listBlockedUsers: os.listBlockedUsers.handler(({ input, context }) =>
      listBlockedUsers(chatService, { blockerId: viewerId(context), ...input }),
    ),

    blockUser: os.blockUser.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors({ BAD_REQUEST: ChatSelfBlockError }, () =>
        blockUser(chatService, userId, input.blockedId, context.clientMeta),
      );
    }),

    unblockUser: os.unblockUser.handler(({ input, context }) => {
      return unblockUser(chatService, viewerId(context), input.blockedId, context.clientMeta);
    }),

    listIgnoredUsers: os.listIgnoredUsers.handler(({ input, context }) =>
      listIgnoredUsers(chatService, { ignorerId: viewerId(context), ...input }),
    ),

    ignoreUser: os.ignoreUser.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors({ BAD_REQUEST: ChatSelfIgnoreError }, () =>
        ignoreUser(chatService, userId, input.ignoredId, context.clientMeta),
      );
    }),

    unignoreUser: os.unignoreUser.handler(({ input, context }) => {
      return unignoreUser(chatService, viewerId(context), input.ignoredId, context.clientMeta);
    }),

    createPrivateRoom: os.createPrivateRoom.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors({ CONFLICT: ChatRoomLimitReachedError }, () =>
        createPrivateRoom(chatService, { userId, name: input.name, ...context.clientMeta }),
      );
    }),

    deletePrivateRoom: os.deletePrivateRoom.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors(
        { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomOwnershipError },
        () =>
          deletePrivateRoom(chatService, { roomId: input.roomId, userId, ...context.clientMeta }),
      );
    }),

    joinRoom: os.joinRoom.handler(async ({ input, context }) => {
      const userId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_ROOM_JOIN, userId),
        JOIN_ROOM_RATE_LIMIT,
      );
      return mapErrors(
        {
          NOT_FOUND: ChatRoomJoinCodeNotFoundError,
          FORBIDDEN: [ChatRoomBannedError, ChatRoomLockedError, ChatRoomInviteOnlyError],
        },
        () =>
          joinRoom(membershipService, { userId, joinCode: input.joinCode, ...context.clientMeta }),
      );
    }),

    joinPublicRoom: os.joinPublicRoom.handler(async ({ input, context }) => {
      const userId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_ROOM_JOIN, userId),
        JOIN_ROOM_RATE_LIMIT,
      );
      return mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomBannedError, ChatRoomLockedError, ChatRoomInviteOnlyError],
        },
        () =>
          joinPublicRoom(membershipService, {
            roomId: input.roomId,
            userId,
            ...context.clientMeta,
          }),
      );
    }),

    adminJoinRoom: os.adminJoinRoom.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'update');
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        adminJoinRoom(membershipService, { roomId: input.roomId, userId, ip, userAgent }),
      );
    }),

    leaveRoom: os.leaveRoom.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors(
        {
          BAD_REQUEST: [ChatRoomLastModeratorError, ChatRoomOwnerCannotLeaveError],
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: ChatRoomNotMemberError,
        },
        () => leaveRoom(membershipService, { userId, roomId: input.roomId, ...context.clientMeta }),
      );
    }),

    inviteToRoom: os.inviteToRoom.handler(async ({ input, context }) => {
      const actorId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_ROOM_INVITE, actorId),
        ROOM_INVITE_RATE_LIMIT,
      );
      return mapErrors(
        {
          BAD_REQUEST: [ChatRoomInviteSelfError, ChatRoomInviteeNotPlayerError],
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [
            ChatRoomInviteForbiddenError,
            ChatRoomInviteeBannedError,
            ChatRoomLockedError,
            ChatRoomBannedError,
          ],
          CONFLICT: [ChatRoomInviteeAlreadyMemberError, ChatRoomInvitePendingError],
        },
        () =>
          inviteToRoom(inviteService, {
            actorId,
            roomId: input.roomId,
            userId: input.userId,
            ...context.clientMeta,
          }),
      );
    }),

    searchRoomInviteCandidates: os.searchRoomInviteCandidates.handler(
      async ({ input, context }) => {
        const actorId = viewerId(context);
        await assertRateLimit(
          limiter,
          makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_ROOM_INVITE_LOOKUP, actorId),
          ROOM_INVITE_LOOKUP_RATE_LIMIT,
        );
        return mapErrors(
          { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomInviteForbiddenError },
          () =>
            searchRoomInviteCandidates(inviteService, {
              actorId,
              ...input,
              ...context.clientMeta,
            }),
        );
      },
    ),

    getRoomInviteStatuses: os.getRoomInviteStatuses.handler(async ({ input, context }) => {
      const actorId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_ROOM_INVITE_LOOKUP, actorId),
        ROOM_INVITE_LOOKUP_RATE_LIMIT,
      );
      return mapErrors(
        { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomInviteForbiddenError },
        () => getRoomInviteStatuses(inviteService, { actorId, ...input, ...context.clientMeta }),
      );
    }),

    listMyRoomInvites: os.listMyRoomInvites.handler(({ context }) =>
      listMyRoomInvites(inviteService, viewerId(context)),
    ),

    acceptRoomInvite: os.acceptRoomInvite.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors(
        {
          NOT_FOUND: [ChatRoomInviteNotFoundError, ChatRoomNotFoundError],
          FORBIDDEN: [ChatRoomBannedError, ChatRoomLockedError, ChatRoomInviterBlockedError],
        },
        () =>
          acceptRoomInvite(inviteService, {
            userId,
            inviteId: input.inviteId,
            ...context.clientMeta,
          }),
      );
    }),

    declineRoomInvite: os.declineRoomInvite.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors({ NOT_FOUND: ChatRoomInviteNotFoundError }, () =>
        declineRoomInvite(inviteService, {
          userId,
          inviteId: input.inviteId,
          ...context.clientMeta,
        }),
      );
    }),

    getRoom: os.getRoom.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerBannedError],
        },
        () => getRoom(chatService, { roomId: input.roomId, viewerId: resolveViewerId(context) }),
      ),
    ),

    getRoomRules: os.getRoomRules.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerBannedError],
        },
        () => listRoomRules(chatService, input.roomId, resolveViewerId(context)),
      ),
    ),

    updatePrivateRoom: os.updatePrivateRoom.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomOwnershipError }, () =>
        updatePrivateRoom(chatService, {
          ...input,
          actorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),

    createRoomRule: os.createRoomRule.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatRoomNotModeratorError],
        },
        () =>
          createRoomRule(chatService, {
            ...input,
            actorId: viewerId(context),
            ...context.clientMeta,
          }),
      ),
    ),

    updateRoomRule: os.updateRoomRule.handler(({ input, context }) =>
      mapErrors(
        { FORBIDDEN: ChatRoomNotModeratorError, BAD_REQUEST: ChatRoomRuleNotFoundError },
        () =>
          updateRoomRule(chatService, {
            ...input,
            actorId: viewerId(context),
            ...context.clientMeta,
          }),
      ),
    ),

    deleteRoomRule: os.deleteRoomRule.handler(({ input, context }) =>
      mapErrors(
        { FORBIDDEN: ChatRoomNotModeratorError, BAD_REQUEST: ChatRoomRuleNotFoundError },
        () =>
          deleteRoomRule(chatService, {
            ...input,
            actorId: viewerId(context),
            ...context.clientMeta,
          }),
      ),
    ),

    getRoomConfiguration: os.getRoomConfiguration.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerBannedError],
        },
        () => getRoomConfiguration(chatService, input.roomId, resolveViewerId(context)),
      ),
    ),

    updateRoomConfiguration: os.updateRoomConfiguration.handler(({ input, context }) =>
      mapErrors({ FORBIDDEN: ChatRoomNotModeratorError }, () =>
        updateRoomConfiguration(chatService, {
          ...input,
          actorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),

    listRoomUsers: os.listRoomUsers.handler(({ input, context }) =>
      mapErrors({ FORBIDDEN: ChatRoomNotModeratorError }, () =>
        listRoomUsers(chatService, { ...input, actorId: viewerId(context) }),
      ),
    ),

    listRoomBlockedUsers: os.listRoomBlockedUsers.handler(({ input, context }) =>
      mapErrors({ FORBIDDEN: ChatRoomNotModeratorError }, () =>
        listRoomBlockedUsers(chatService, { ...input, actorId: viewerId(context) }),
      ),
    ),

    removeMember: os.removeMember.handler(({ input, context }) => {
      const moderatorId = viewerId(context);
      return mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: ChatRoomNotModeratorError,
          BAD_REQUEST: ChatRoomSelfModerationError,
        },
        () =>
          removeRoomMember(membershipService, {
            moderatorId,
            roomId: input.roomId,
            userId: input.userId,
            ...context.clientMeta,
          }),
      );
    }),

    setMemberRole: os.setMemberRole.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatRoomNotModeratorError],
          BAD_REQUEST: ChatRoomSelfModerationError,
        },
        () =>
          setMemberRole(membershipService, {
            actorId: viewerId(context),
            roomId: input.roomId,
            userId: input.userId,
            role: input.role,
            ...context.clientMeta,
          }),
      ),
    ),

    banRoomMember: os.banRoomMember.handler(({ input, context }) => {
      const moderatorId = viewerId(context);
      return mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: ChatRoomNotModeratorError,
          BAD_REQUEST: ChatRoomSelfModerationError,
        },
        () =>
          banMember(roomBanService, {
            moderatorId,
            roomId: input.roomId,
            userId: input.userId,
            durationSeconds: input.durationSeconds,
            reason: input.reason,
            ...context.clientMeta,
          }),
      );
    }),

    unbanRoomMember: os.unbanRoomMember.handler(({ input, context }) =>
      mapErrors({ FORBIDDEN: ChatRoomNotModeratorError }, () =>
        unbanMember(roomBanService, {
          ...input,
          moderatorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),

    muteRoomMember: os.muteRoomMember.handler(({ input, context }) =>
      mapErrors(
        { FORBIDDEN: ChatRoomNotModeratorError, BAD_REQUEST: ChatRoomSelfModerationError },
        () =>
          muteRoomMember(roomMuteService, {
            roomId: input.roomId,
            userId: input.userId,
            moderatorId: viewerId(context),
            durationSeconds: input.durationSeconds,
            reason: input.reason,
            ...context.clientMeta,
          }),
      ),
    ),

    unmuteRoomMember: os.unmuteRoomMember.handler(({ input, context }) =>
      mapErrors({ FORBIDDEN: ChatRoomNotModeratorError }, () =>
        unmuteRoomMember(roomMuteService, {
          ...input,
          moderatorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),

    listRoomMembers: os.listRoomMembers.handler(({ input, context }) =>
      mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerBannedError],
        },
        () =>
          listRoomMembers(chatService, {
            roomId: input.roomId,
            viewerId: viewerId(context),
          }),
      ),
    ),

    createRoom: os.createRoom.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'create');
      return mapErrors({ CONFLICT: ChatRoomSlugConflictError }, () =>
        createRoom(chatService, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    updateRoom: os.updateRoom.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'update');
      return mapErrors(
        {
          NOT_FOUND: ChatRoomNotFoundError,
          CONFLICT: [ChatRoomSlugConflictError, ChatRoomProtectedError],
        },
        () => updateRoom(chatService, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    listAdminRooms: os.listAdminRooms.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-room', 'view');
      return listAdminRooms(chatService, input);
    }),

    adminListRoomRestrictions: os.adminListRoomRestrictions.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        listRoomRestrictions(restrictionService, input),
      );
    }),

    adminCreateRoomRule: os.adminCreateRoomRule.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'update');
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        adminCreateRoomRule(chatService, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    adminUpdateRoomRule: os.adminUpdateRoomRule.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'update');
      return mapErrors({ NOT_FOUND: [ChatRoomNotFoundError, ChatRoomRuleNotFoundError] }, () =>
        adminUpdateRoomRule(chatService, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    adminDeleteRoomRule: os.adminDeleteRoomRule.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'update');
      return mapErrors({ NOT_FOUND: [ChatRoomNotFoundError, ChatRoomRuleNotFoundError] }, () =>
        adminDeleteRoomRule(chatService, { ...input, actorId: userId, ip, userAgent }),
      );
    }),

    adminUpdateRoomConfiguration: os.adminUpdateRoomConfiguration.handler(
      async ({ input, context }) => {
        const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'update');
        return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
          adminUpdateRoomConfiguration(chatService, { ...input, actorId: userId, ip, userAgent }),
        );
      },
    ),

    deleteRoom: os.deleteRoom.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'chat-room', 'delete');
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError, CONFLICT: ChatRoomProtectedError }, () =>
        deleteRoom(chatService, input.id, userId, { ip, userAgent }),
      );
    }),

    adminListBlockedUsers: os.adminListBlockedUsers.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return adminListBlockedUsers(chatService, input);
    }),

    adminListIgnoredUsers: os.adminListIgnoredUsers.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return adminListIgnoredUsers(chatService, input);
    }),

    adminMute: os.adminMute.handler(async ({ input, context }) => {
      const actor = await assertChatModerator(context);
      return mapErrors(MODERATION_TARGET_ERRORS, () =>
        moderationService.mute({ ...input, ...actor }),
      );
    }),

    adminUnmute: os.adminUnmute.handler(async ({ input, context }) =>
      moderationService.unmute({ ...input, ...(await assertChatModerator(context)) }),
    ),

    adminListMutes: os.adminListMutes.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return moderationService.listMutes(input.userIds);
    }),

    adminSetCooldown: os.adminSetCooldown.handler(async ({ input, context }) => {
      const actor = await assertChatModerator(context);
      return mapErrors(MODERATION_TARGET_ERRORS, () =>
        moderationService.setCooldown({ ...input, ...actor }),
      );
    }),

    adminLiftCooldown: os.adminLiftCooldown.handler(async ({ input, context }) =>
      moderationService.liftCooldown({ ...input, ...(await assertChatModerator(context)) }),
    ),

    adminListCooldowns: os.adminListCooldowns.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return moderationService.listCooldowns(input.userIds);
    }),

    adminBan: os.adminBan.handler(async ({ input, context }) => {
      const actor = await assertChatModerator(context);
      return mapErrors(MODERATION_TARGET_ERRORS, () =>
        moderationService.ban({ ...input, ...actor }),
      );
    }),

    adminUnban: os.adminUnban.handler(async ({ input, context }) =>
      moderationService.unban({ ...input, ...(await assertChatModerator(context)) }),
    ),

    adminListBans: os.adminListBans.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'chat-moderation', 'view');
      return moderationService.listBans(input.userIds);
    }),
  });
}
