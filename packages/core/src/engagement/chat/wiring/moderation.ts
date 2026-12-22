import * as z from 'zod';
import {
  EVENT_BUS,
  DRIZZLE,
  type CoreTokenCatalog,
  optionalPort,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import {
  JOB_QUEUE,
  queue,
  CHAT_REALTIME_TRANSPORT,
  CHAT_MODERATION,
  ACCOUNT_READER,
  AUDIT_WRITER,
  PLATFORM_CONFIG,
  playerIdsOf,
  CHAT_MODERATION_EXPIRY_DEFAULT_CRON,
  type ChatModeration,
  createCell,
} from '@openora/core/contracts';
import {
  sweepExpiredModeration,
  type ModerationExpiryDeps,
} from '../service/moderation/sweep-expired-moderation.js';
import {
  deleteMessageAsModerator,
  type MessageModerationDeps,
} from '../service/message/delete-own-message.js';
import {
  type BanDeps,
  banPlayer,
  unbanPlayer,
  listPlayerBans,
} from '../service/moderation/ban-player.js';
import {
  assertSenderNotRestricted,
  mutePlayer,
  unmutePlayer,
  listPlayerMutes,
} from '../service/moderation/mute-player.js';
import { setCooldown, liftCooldown, listCooldowns } from '../service/moderation/set-cooldown.js';
import { chatLogger } from '../service/shared/chat-logger.js';

const CHAT_MODERATION_EXPIRY_QUEUE = queue('chat-moderation-expiry');

type Ctx = PluginContext<CoreTokenCatalog>;
type Container = TypedContainer<CoreTokenCatalog>;

export const EmptyJobPayloadSchema = z.object({});

export function createChatModeration(deps: MessageModerationDeps & BanDeps): ChatModeration {
  return {
    assertCanSend: (userId, roomId, isPublic = true) =>
      assertSenderNotRestricted(deps, userId, roomId, isPublic),
    deleteMessage: (id, actorId, meta, actorType = 'admin') =>
      deleteMessageAsModerator(deps, { id, actorId, meta, actorType }),
    mute: (input) => mutePlayer(deps, { ...input, durationSeconds: input.durationSeconds ?? null }),
    unmute: (input) => unmutePlayer(deps, input),
    listMutes: (userIds) => listPlayerMutes(deps, userIds),
    setCooldown: (input) => setCooldown(deps, input),
    liftCooldown: (input) => liftCooldown(deps, input),
    listCooldowns: (userIds, tx) => listCooldowns(deps, userIds, tx),
    ban: (input) => banPlayer(deps, { ...input, durationSeconds: input.durationSeconds ?? null }),
    unban: (input) => unbanPlayer(deps, input),
    listBans: (userIds) => listPlayerBans(deps, userIds),
  };
}

export function chatModerationFrom(c: Container) {
  return createChatModeration({
    drizzle: c.get(DRIZZLE),
    transport: c.get(CHAT_REALTIME_TRANSPORT),
    audit: c.get(AUDIT_WRITER),
    events: c.get(EVENT_BUS),
  });
}

export function roomModerationDepsFrom(c: Container) {
  return {
    roomBanService: {
      drizzle: c.get(DRIZZLE),
      events: c.get(EVENT_BUS),
      audit: c.get(AUDIT_WRITER),
      transport: c.get(CHAT_REALTIME_TRANSPORT),
      identityReader: playerIdsOf(c.get(ACCOUNT_READER), chatLogger),
    },
    roomMuteService: { drizzle: c.get(DRIZZLE), audit: c.get(AUDIT_WRITER) },
    restrictionService: { drizzle: c.get(DRIZZLE), accounts: c.get(ACCOUNT_READER) },
    moderationService: c.get(CHAT_MODERATION),
  };
}

export function registerModerationExpiry(ctx: Ctx) {
  const bound = createCell<ModerationExpiryDeps | undefined>(undefined);
  ctx.jobs.worker({
    queue: CHAT_MODERATION_EXPIRY_QUEUE,
    schema: EmptyJobPayloadSchema,
    handler: async () => {
      const deps = bound.get();
      if (!deps) {
        chatLogger.warn('chat-moderation-expiry sweep skipped - service not constructed');
        return;
      }
      const { mutes, bans, cooldowns } = await sweepExpiredModeration(deps);
      if (mutes > 0 || bans > 0 || cooldowns > 0) {
        chatLogger.info({ mutes, bans, cooldowns }, 'chat moderation expiry recorded');
      }
    },
  });
  return (c: Container, schedules: boolean) => {
    bound.set({ drizzle: c.get(DRIZZLE), audit: c.get(AUDIT_WRITER) });
    const cron =
      optionalPort(c, PLATFORM_CONFIG)?.chat.moderationExpiry?.cron ??
      CHAT_MODERATION_EXPIRY_DEFAULT_CRON;
    if (schedules) {
      void c
        .get(JOB_QUEUE)
        .schedule(CHAT_MODERATION_EXPIRY_QUEUE, 'chat-moderation-expiry.cron', {}, { cron })
        .catch((err: unknown) =>
          chatLogger.error({ err }, 'chat-moderation-expiry schedule failed'),
        );
    }
  };
}
