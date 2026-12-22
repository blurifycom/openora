import { requireAdmin, type AdminGuard, mapErrors, assertRateLimit } from '@openora/core/server';
import {
  ChatRoomBannedError,
  ChatRoomNotMemberError,
  ChatRoomInviteOnlyError,
  ChatRoomLockedError,
  ChatRoomNotFoundError,
} from '../service/shared/shared.errors.js';
import { makeRateLimitKey, RATE_LIMIT_KEYS } from '@openora/core/contracts';
import {
  getOnlineCount,
  listRoomUsers,
  listRoomMembers,
} from '../service/membership/list-room-users.js';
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
import { type ChatOs, type ChatRouterDeps, viewerId, authorizeChannel } from './shared.js';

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

function joinRoutes(
  os: ChatOs,
  { membershipService, limiter }: ChatRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    joinRoom: os.joinRoom.handler(async ({ input, context }) => {
      const userId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_ROOM_JOIN, userId),
        JOIN_ROOM_RATE_LIMIT,
      );
      return mapErrors(
        { FORBIDDEN: [ChatRoomBannedError, ChatRoomLockedError, ChatRoomInviteOnlyError] },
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

    adminJoinRoom: os.adminJoinRoom
      .use(requireAdmin(adminGuard, 'chat-room', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
          adminJoinRoom(membershipService, { roomId: input.roomId, userId, ip, userAgent }),
        );
      }),

    leaveRoom: os.leaveRoom.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors(
        { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError },
        () => leaveRoom(membershipService, { userId, roomId: input.roomId, ...context.clientMeta }),
      );
    }),
  };
}

function inviteRoutes(os: ChatOs, { inviteService, limiter }: ChatRouterDeps) {
  return {
    inviteToRoom: os.inviteToRoom.handler(async ({ input, context }) => {
      const actorId = viewerId(context);
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.CHAT_ROOM_INVITE, actorId),
        ROOM_INVITE_RATE_LIMIT,
      );
      return mapErrors(
        { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: [ChatRoomLockedError, ChatRoomBannedError] },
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
        return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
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
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        getRoomInviteStatuses(inviteService, { actorId, ...input, ...context.clientMeta }),
      );
    }),
  };
}

function inviteAnswerRoutes(os: ChatOs, { inviteService }: ChatRouterDeps) {
  return {
    listMyRoomInvites: os.listMyRoomInvites.handler(({ context }) =>
      listMyRoomInvites(inviteService, viewerId(context)),
    ),

    acceptRoomInvite: os.acceptRoomInvite.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors(
        { NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: [ChatRoomBannedError, ChatRoomLockedError] },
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
      return declineRoomInvite(inviteService, {
        userId,
        inviteId: input.inviteId,
        ...context.clientMeta,
      });
    }),
  };
}

function memberRoutes(os: ChatOs, { chatService, membershipService }: ChatRouterDeps) {
  return {
    listRoomUsers: os.listRoomUsers.handler(({ input, context }) =>
      listRoomUsers(chatService, { ...input, actorId: viewerId(context) }),
    ),

    removeMember: os.removeMember.handler(({ input, context }) => {
      const moderatorId = viewerId(context);
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        removeRoomMember(membershipService, {
          moderatorId,
          roomId: input.roomId,
          userId: input.userId,
          ...context.clientMeta,
        }),
      );
    }),

    setMemberRole: os.setMemberRole.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError }, () =>
        setMemberRole(membershipService, {
          actorId: viewerId(context),
          roomId: input.roomId,
          userId: input.userId,
          role: input.role,
          ...context.clientMeta,
        }),
      ),
    ),

    listRoomMembers: os.listRoomMembers.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError }, () =>
        listRoomMembers(chatService, {
          roomId: input.roomId,
          viewerId: viewerId(context),
        }),
      ),
    ),

    getOnlineCount: os.getOnlineCount.handler(async ({ input, context }) =>
      getOnlineCount(chatService, await authorizeChannel(chatService, input, context)),
    ),
  };
}

export function membershipRouter(os: ChatOs, deps: ChatRouterDeps, adminGuard: AdminGuard) {
  return {
    ...joinRoutes(os, deps, adminGuard),
    ...inviteRoutes(os, deps),
    ...inviteAnswerRoutes(os, deps),
    ...memberRoutes(os, deps),
  };
}
