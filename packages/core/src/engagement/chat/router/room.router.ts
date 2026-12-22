import { requireAdmin, type AdminGuard, mapErrors } from '@openora/core/server';
import { ChatRoomNotMemberError, ChatRoomNotFoundError } from '../service/shared/shared.errors.js';
import {
  ChatRoomProtectedError,
  ChatRoomSlugConflictError,
  ChatRoomRuleNotFoundError,
} from '../service/room/room.errors.js';
import { listRooms, listModeratedRooms, getRoom } from '../service/room/list-rooms.js';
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
import { type ChatOs, type ChatRouterDeps, viewerId, resolveViewerId } from './shared.js';

function playerRoomRoutes(os: ChatOs, { chatService }: ChatRouterDeps) {
  return {
    listRooms: os.listRooms.handler(({ context }) => {
      return listRooms(chatService, resolveViewerId(context));
    }),

    listModeratedRooms: os.listModeratedRooms.handler(({ input, context }) =>
      listModeratedRooms(chatService, { ...input, viewerId: viewerId(context) }),
    ),

    createPrivateRoom: os.createPrivateRoom.handler(({ input, context }) => {
      const userId = viewerId(context);
      return createPrivateRoom(chatService, { userId, name: input.name, ...context.clientMeta });
    }),

    deletePrivateRoom: os.deletePrivateRoom.handler(({ input, context }) => {
      const userId = viewerId(context);
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        deletePrivateRoom(chatService, { roomId: input.roomId, userId, ...context.clientMeta }),
      );
    }),

    getRoom: os.getRoom.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError }, () =>
        getRoom(chatService, { roomId: input.roomId, viewerId: resolveViewerId(context) }),
      ),
    ),

    updatePrivateRoom: os.updatePrivateRoom.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
        updatePrivateRoom(chatService, {
          ...input,
          actorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),
  };
}

function roomRuleRoutes(os: ChatOs, { chatService }: ChatRouterDeps) {
  return {
    getRoomRules: os.getRoomRules.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError }, () =>
        listRoomRules(chatService, input.roomId, resolveViewerId(context)),
      ),
    ),

    createRoomRule: os.createRoomRule.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError }, () =>
        createRoomRule(chatService, {
          ...input,
          actorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),

    updateRoomRule: os.updateRoomRule.handler(({ input, context }) =>
      mapErrors({ BAD_REQUEST: ChatRoomRuleNotFoundError }, () =>
        updateRoomRule(chatService, {
          ...input,
          actorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),

    deleteRoomRule: os.deleteRoomRule.handler(({ input, context }) =>
      mapErrors({ BAD_REQUEST: ChatRoomRuleNotFoundError }, () =>
        deleteRoomRule(chatService, {
          ...input,
          actorId: viewerId(context),
          ...context.clientMeta,
        }),
      ),
    ),

    getRoomConfiguration: os.getRoomConfiguration.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: ChatRoomNotFoundError, FORBIDDEN: ChatRoomNotMemberError }, () =>
        getRoomConfiguration(chatService, input.roomId, resolveViewerId(context)),
      ),
    ),

    updateRoomConfiguration: os.updateRoomConfiguration.handler(({ input, context }) =>
      updateRoomConfiguration(chatService, {
        ...input,
        actorId: viewerId(context),
        ...context.clientMeta,
      }),
    ),
  };
}

function adminRoomRoutes(os: ChatOs, { chatService }: ChatRouterDeps, adminGuard: AdminGuard) {
  return {
    createRoom: os.createRoom
      .use(requireAdmin(adminGuard, 'chat-room', 'create'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ CONFLICT: ChatRoomSlugConflictError }, () =>
          createRoom(chatService, { ...input, actorId: userId, ip, userAgent }),
        );
      }),

    updateRoom: os.updateRoom
      .use(requireAdmin(adminGuard, 'chat-room', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors(
          {
            NOT_FOUND: ChatRoomNotFoundError,
            CONFLICT: [ChatRoomSlugConflictError, ChatRoomProtectedError],
          },
          () => updateRoom(chatService, { ...input, actorId: userId, ip, userAgent }),
        );
      }),

    listAdminRooms: os.listAdminRooms
      .use(requireAdmin(adminGuard, 'chat-room', 'view'))
      .handler(async ({ input }) => {
        return listAdminRooms(chatService, input);
      }),

    adminCreateRoomRule: os.adminCreateRoomRule
      .use(requireAdmin(adminGuard, 'chat-room', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
          adminCreateRoomRule(chatService, { ...input, actorId: userId, ip, userAgent }),
        );
      }),

    adminUpdateRoomRule: os.adminUpdateRoomRule
      .use(requireAdmin(adminGuard, 'chat-room', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: [ChatRoomNotFoundError, ChatRoomRuleNotFoundError] }, () =>
          adminUpdateRoomRule(chatService, { ...input, actorId: userId, ip, userAgent }),
        );
      }),

    adminDeleteRoomRule: os.adminDeleteRoomRule
      .use(requireAdmin(adminGuard, 'chat-room', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: [ChatRoomNotFoundError, ChatRoomRuleNotFoundError] }, () =>
          adminDeleteRoomRule(chatService, { ...input, actorId: userId, ip, userAgent }),
        );
      }),

    adminUpdateRoomConfiguration: os.adminUpdateRoomConfiguration
      .use(requireAdmin(adminGuard, 'chat-room', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
          adminUpdateRoomConfiguration(chatService, { ...input, actorId: userId, ip, userAgent }),
        );
      }),

    deleteRoom: os.deleteRoom
      .use(requireAdmin(adminGuard, 'chat-room', 'delete'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors(
          { NOT_FOUND: ChatRoomNotFoundError, CONFLICT: ChatRoomProtectedError },
          () => deleteRoom(chatService, input.id, userId, { ip, userAgent }),
        );
      }),
  };
}

export function roomRouter(os: ChatOs, deps: ChatRouterDeps, adminGuard: AdminGuard) {
  return {
    ...playerRoomRoutes(os, deps),
    ...roomRuleRoutes(os, deps),
    ...adminRoomRoutes(os, deps, adminGuard),
  };
}
