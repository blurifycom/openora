import { requireAdmin, actorFields, type AdminGuard, mapErrors } from '@openora/core/server';
import {
  ChatRoomNotFoundError,
  ChatAdminPrivateRoomModerationError,
} from '../service/shared/shared.errors.js';
import { listRoomBlockedUsers } from '../service/membership/list-room-users.js';
import { banMember, unbanMember } from '../service/moderation/ban-member.js';
import { muteRoomMember, unmuteRoomMember } from '../service/moderation/mute-room-member.js';
import { listRoomRestrictions } from '../service/moderation/list-room-restrictions.js';
import { type ChatOs, type ChatRouterDeps, viewerId } from './shared.js';

const MODERATION_TARGET_ERRORS = {
  NOT_FOUND: ChatRoomNotFoundError,
  BAD_REQUEST: ChatAdminPrivateRoomModerationError,
};

function roomModerationRoutes(
  os: ChatOs,
  { chatService, roomBanService, roomMuteService, restrictionService }: ChatRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    listRoomBlockedUsers: os.listRoomBlockedUsers.handler(({ input, context }) =>
      listRoomBlockedUsers(chatService, { ...input, actorId: viewerId(context) }),
    ),

    banRoomMember: os.banRoomMember.handler(({ input, context }) => {
      const moderatorId = viewerId(context);
      return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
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
      unbanMember(roomBanService, {
        ...input,
        moderatorId: viewerId(context),
        ...context.clientMeta,
      }),
    ),

    muteRoomMember: os.muteRoomMember.handler(({ input, context }) =>
      muteRoomMember(roomMuteService, {
        roomId: input.roomId,
        userId: input.userId,
        moderatorId: viewerId(context),
        durationSeconds: input.durationSeconds,
        reason: input.reason,
        ...context.clientMeta,
      }),
    ),

    unmuteRoomMember: os.unmuteRoomMember.handler(({ input, context }) =>
      unmuteRoomMember(roomMuteService, {
        ...input,
        moderatorId: viewerId(context),
        ...context.clientMeta,
      }),
    ),

    adminListRoomRestrictions: os.adminListRoomRestrictions
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return mapErrors({ NOT_FOUND: ChatRoomNotFoundError }, () =>
          listRoomRestrictions(restrictionService, input),
        );
      }),
  };
}

function platformModerationRoutes(
  os: ChatOs,
  { moderationService }: ChatRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    adminMute: os.adminMute
      .use(requireAdmin(adminGuard, 'chat-moderation', 'moderate'))
      .handler(async ({ input, context }) => {
        const actor = actorFields(context.admin);
        return mapErrors(MODERATION_TARGET_ERRORS, () =>
          moderationService.mute({ ...input, ...actor }),
        );
      }),

    adminUnmute: os.adminUnmute
      .use(requireAdmin(adminGuard, 'chat-moderation', 'moderate'))
      .handler(async ({ input, context }) =>
        moderationService.unmute({ ...input, ...actorFields(context.admin) }),
      ),

    adminListMutes: os.adminListMutes
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return moderationService.listMutes(input.userIds);
      }),

    adminSetCooldown: os.adminSetCooldown
      .use(requireAdmin(adminGuard, 'chat-moderation', 'moderate'))
      .handler(async ({ input, context }) => {
        const actor = actorFields(context.admin);
        return mapErrors(MODERATION_TARGET_ERRORS, () =>
          moderationService.setCooldown({ ...input, ...actor }),
        );
      }),

    adminLiftCooldown: os.adminLiftCooldown
      .use(requireAdmin(adminGuard, 'chat-moderation', 'moderate'))
      .handler(async ({ input, context }) =>
        moderationService.liftCooldown({
          ...input,
          ...actorFields(context.admin),
        }),
      ),

    adminListCooldowns: os.adminListCooldowns
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return moderationService.listCooldowns(input.userIds);
      }),

    adminBan: os.adminBan
      .use(requireAdmin(adminGuard, 'chat-moderation', 'moderate'))
      .handler(async ({ input, context }) => {
        const actor = actorFields(context.admin);
        return mapErrors(MODERATION_TARGET_ERRORS, () =>
          moderationService.ban({ ...input, ...actor }),
        );
      }),

    adminUnban: os.adminUnban
      .use(requireAdmin(adminGuard, 'chat-moderation', 'moderate'))
      .handler(async ({ input, context }) =>
        moderationService.unban({ ...input, ...actorFields(context.admin) }),
      ),

    adminListBans: os.adminListBans
      .use(requireAdmin(adminGuard, 'chat-moderation', 'view'))
      .handler(async ({ input }) => {
        return moderationService.listBans(input.userIds);
      }),
  };
}

export function moderationRouter(os: ChatOs, deps: ChatRouterDeps, adminGuard: AdminGuard) {
  return {
    ...roomModerationRoutes(os, deps, adminGuard),
    ...platformModerationRoutes(os, deps, adminGuard),
  };
}
