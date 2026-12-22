import {
  ChatRoomNotMemberError,
  ChatPlayerBannedError,
  ChatRoomNotFoundError,
} from '../service/shared/shared.errors.js';
import { populateContractRouterPaths } from '@orpc/contract';
import {
  mapErrors,
  implementContract,
  getUserId,
  STAFF_ALLOWED,
  upstreamDownAs503,
  throwIfSessionUnavailable,
  type OssContext,
} from '@openora/core/server';
import {
  type ChatModeration,
  type RateLimiterAdapter,
  type RealtimeClientAuthorizer,
} from '@openora/core/contracts';
import { chatContract, type ChatRoom } from '../contract/index.js';
import { verifyChannelAccess } from '../service/access/verify-room-access.js';
import { type ChatDeps, type MembershipDeps } from '../service/shared/deps.js';
import { type RoomInviteDeps } from '../service/membership/room-invite-deps.js';
import { type RoomBanDeps } from '../service/moderation/ban-member.js';
import { type RoomMuteDeps } from '../service/moderation/mute-room-member.js';
import { type RoomRestrictionDeps } from '../service/moderation/list-room-restrictions.js';

const chat = populateContractRouterPaths({ chat: chatContract }).chat;

export function createChatOs() {
  return implementContract(chat).use(async ({ next }) => {
    try {
      return await next();
    } catch (err) {
      throw upstreamDownAs503(err);
    }
  });
}

export type ChatOs = ReturnType<typeof createChatOs>;

export type ChatRouterDeps = {
  chatService: ChatDeps;
  membershipService: MembershipDeps;
  inviteService: RoomInviteDeps;
  roomBanService: RoomBanDeps;
  roomMuteService: RoomMuteDeps;
  restrictionService: RoomRestrictionDeps;
  moderationService: ChatModeration;
  authorizer: RealtimeClientAuthorizer;
  limiter: RateLimiterAdapter;
};

export const viewerId = (context: unknown) => getUserId(context, STAFF_ALLOWED);

export function resolveViewerId(context: OssContext) {
  throwIfSessionUnavailable(context);
  return context.auth?.userId;
}

export function authorizeChannel(
  chatService: ChatRouterDeps['chatService'],
  input: { roomId?: ChatRoom['id'] | null },
  context: OssContext,
) {
  return mapErrors(
    {
      NOT_FOUND: ChatRoomNotFoundError,
      FORBIDDEN: [ChatRoomNotMemberError, ChatPlayerBannedError],
    },
    () => verifyChannelAccess(chatService, input.roomId ?? null, resolveViewerId(context)),
  );
}
