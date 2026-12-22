import {
  membershipDepsFrom,
  registerInviteExpiry,
  registerAccountLifecycle,
} from './wiring/membership.js';
import {
  chatModerationFrom,
  roomModerationDepsFrom,
  registerModerationExpiry,
} from './wiring/moderation.js';
import {
  contextRoomDepsFrom,
  registerContextRoomCommands,
  registerRoomPurge,
  createChatContextRooms,
} from './wiring/room.js';
import { chatDepsFrom, registerSystemCards, createChatSystemWriter } from './wiring/message.js';
import { registerRemoteIdentity } from './wiring/remote.js';
import { createChatRoomAccess } from './wiring/access.js';
import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  parseInternalCallers,
  RemoteDomainSelfRefusal,
  type CoreTokenCatalog,
  type Plugin,
  optionalPort,
} from '@openora/core/server';
import {
  CHAT_REALTIME_TRANSPORT,
  CHAT_REALTIME_CLIENT_AUTHORIZER,
  RATE_LIMITER,
  CHAT_SYSTEM_WRITER,
  CHAT_BLOCK_READER,
  CHAT_BLOCK_WRITER,
  CHAT_CONTEXT_ROOMS,
  CHAT_CONTEXT_ROOM_COMMANDS,
  CHAT_CONTEXT_SEND_POLICY,
  CHAT_MODERATION,
  CHAT_ROOM_ACCESS,
  ACCOUNT_READER,
  REALTIME_TRANSPORT,
  REALTIME_CLIENT_AUTHORIZER,
  PLAY_ELIGIBILITY,
  type ChatBlockWriter,
} from '@openora/core/contracts';
import { createRoomInviteDeps } from './service/membership/room-invite-deps.js';
import { createChatRouter } from './router/index.js';
import { blockUser } from './service/relation/block-user.js';
import {
  getBlockedUserIds,
  getBlockerIds,
  getExcludedUserIds,
  isBlocked,
} from './service/relation/excluded-sender-ids-for.js';
import { ignoreUser } from './service/relation/ignore-user.js';
import type { ChatDeps } from './service/shared/deps.js';
import { createInternalBlocksRouter } from './router/internal-blocks.router.js';

function createChatBlockWriter(deps: ChatDeps): ChatBlockWriter {
  return {
    blockUser: (blockerId, blockedId) => blockUser(deps, blockerId, blockedId),
    ignoreUser: (ignorerId, ignoredId) => ignoreUser(deps, ignorerId, ignoredId),
    getExcludedUserIds: (viewerId) => getExcludedUserIds(deps, viewerId),
    getBlockedUserIds: (viewerId) => getBlockedUserIds(deps, viewerId),
    getBlockerIds: (userId) => getBlockerIds(deps, userId),
    isBlocked,
  };
}

export default {
  id: 'chat',
  dependsOn: ['identity', 'audit', 'iam'],
  register(ctx) {
    if (process.env['CHAT_SERVICE_URL']) {
      throw new RemoteDomainSelfRefusal(
        'CHAT_SERVICE_URL is set, but this process loads the chat module itself, so the chat ' +
          'ports would be bound twice. Unset it here, or leave chat out of this process and load ' +
          'chat-remote instead.',
      );
    }
    const remoteIdentity = registerRemoteIdentity(ctx);
    ctx.provide(CHAT_REALTIME_TRANSPORT, (c) => c.get(REALTIME_TRANSPORT));
    ctx.provide(CHAT_REALTIME_CLIENT_AUTHORIZER, (c) => c.get(REALTIME_CLIENT_AUTHORIZER));
    ctx.provide(CHAT_CONTEXT_SEND_POLICY, () => ({ check: async () => ({ allowed: true }) }));
    ctx.provide(CHAT_MODERATION, chatModerationFrom);
    ctx.provide(CHAT_SYSTEM_WRITER, (c) => createChatSystemWriter(chatDepsFrom(c)));
    ctx.provide(CHAT_BLOCK_WRITER, (c) => createChatBlockWriter(chatDepsFrom(c)));
    ctx.provide(CHAT_BLOCK_READER, (c) => createChatBlockWriter(chatDepsFrom(c)));
    ctx.provide(CHAT_CONTEXT_ROOMS, (c) => createChatContextRooms(contextRoomDepsFrom(c)));
    ctx.provide(CHAT_CONTEXT_ROOM_COMMANDS, (c) => c.get(CHAT_CONTEXT_ROOMS));
    ctx.provide(CHAT_ROOM_ACCESS, createChatRoomAccess);
    const blockReaderCallerNames = parseInternalCallers(process.env['CHAT_BLOCK_READER_CALLERS']);
    ctx.routers.addInternal('chat', (c) =>
      createInternalBlocksRouter(createChatBlockWriter(chatDepsFrom(c)), blockReaderCallerNames),
    );

    const bindModerationExpiry = registerModerationExpiry(ctx);
    const bindInviteExpiry = registerInviteExpiry(ctx);
    const bindSystemCards = registerSystemCards(ctx);
    const bindContextRoomCommands = registerContextRoomCommands(ctx);
    const bindAccountLifecycle = registerAccountLifecycle(ctx);
    const bindRoomPurge = registerRoomPurge(ctx);

    ctx.routers.add('chat', (c, options) => {
      const schedules = options?.mounted !== false;
      const chatService = chatDepsFrom(c);
      bindModerationExpiry(c, schedules);
      const membershipService = membershipDepsFrom(c);
      bindAccountLifecycle(c, membershipService);
      bindRoomPurge(c, schedules);
      bindSystemCards(c);
      bindContextRoomCommands(c);
      const inviteService = createRoomInviteDeps(
        c.get(DRIZZLE),
        c.get(EVENT_BUS),
        c.get(ACCOUNT_READER),
        membershipService,
        remoteIdentity ? undefined : optionalPort(c, PLAY_ELIGIBILITY),
      );
      bindInviteExpiry(c, inviteService, schedules);
      return createChatRouter({
        chatService,
        membershipService,
        inviteService,
        ...roomModerationDepsFrom(c),
        authorizer: c.get(CHAT_REALTIME_CLIENT_AUTHORIZER),
        adminGuard: c.get(ADMIN_GUARD),
        limiter: c.get(RATE_LIMITER),
      });
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
