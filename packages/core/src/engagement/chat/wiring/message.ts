import {
  EVENT_BUS,
  DRIZZLE,
  type CoreTokenCatalog,
  optionalPort,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import {
  CHAT_REALTIME_TRANSPORT,
  CHAT_CONTEXT_SEND_POLICY,
  CHAT_MODERATION,
  ACCOUNT_READER,
  SOCIAL_COMMANDS,
  AUDIT_WRITER,
  PLATFORM_CONFIG,
  type ChatSystemWriter,
  createCell,
} from '@openora/core/contracts';
import { createChatDeps, type ChatDeps } from '../service/shared/deps.js';
import { applySystemCard, type SystemCardDeps } from '../service/message/apply-system-card.js';
import { postSystemMessage, updateSystemMessage } from '../service/message/post-system-message.js';
import { chatLogger } from '../service/shared/chat-logger.js';

type Ctx = PluginContext<CoreTokenCatalog>;
type Container = TypedContainer<CoreTokenCatalog>;

export function createChatSystemWriter(deps: ChatDeps): ChatSystemWriter {
  return {
    postSystemMessage: (args) => postSystemMessage(deps, args),
    updateSystemMessage: (args) => updateSystemMessage(deps, args),
  };
}

export function chatDepsFrom(c: Container) {
  const config = optionalPort(c, PLATFORM_CONFIG)?.chat;
  return createChatDeps({
    drizzle: c.get(DRIZZLE),
    events: c.get(EVENT_BUS),
    transport: c.get(CHAT_REALTIME_TRANSPORT),
    audit: c.get(AUDIT_WRITER),
    moderation: c.get(CHAT_MODERATION),
    accounts: c.get(ACCOUNT_READER),
    allowedAttachmentHosts: config?.allowedAttachmentHosts ?? [],
    profanityFilter: config?.profanityFilter ?? true,
    socialCommands: optionalPort(c, SOCIAL_COMMANDS),
    contextSendPolicy: c.get(CHAT_CONTEXT_SEND_POLICY),
  });
}

export function registerSystemCards(ctx: Ctx) {
  const bound = createCell<SystemCardDeps | undefined>(undefined);
  ctx.events.on('chat.system_message.upserted', async (card) => {
    const deps = bound.get();
    if (!deps) {
      throw new Error('chat system card: service not constructed yet');
    }
    const outcome = await applySystemCard(deps, card);
    if (outcome === 'conflict') {
      chatLogger.error(
        { messageId: card.messageId, roomId: card.roomId },
        'chat system card refused: its id names another message',
      );
    } else if (outcome === 'room-gone') {
      chatLogger.warn(
        { messageId: card.messageId, roomId: card.roomId },
        'chat system card dropped: its room no longer exists',
      );
    } else if (outcome === 'stale') {
      chatLogger.debug(
        { messageId: card.messageId, version: card.version },
        'chat system card skipped: a same or newer version is stored',
      );
    }
  });
  return (c: Container) => {
    bound.set({ drizzle: c.get(DRIZZLE), transport: c.get(CHAT_REALTIME_TRANSPORT) });
  };
}
