import { randomUUID } from 'node:crypto';
import {
  type ChatSystemWriter,
  type CommandChatMessage,
  CHAT_SYSTEM_AUTHOR_ID,
  CHAT_SYSTEM_MESSAGE_VERSION,
  CHAT_SYSTEM_AUTHOR_USERNAME,
} from '@openora/core/contracts';
import type { EventBus, DrizzleService } from '@openora/core/server';
import type { SystemCardUpsert } from './apply-system-card.js';

type CardArgs = Parameters<ChatSystemWriter['updateSystemMessage']>[0];

type OutboxChatSystemWriterDeps = {
  events: EventBus;
  drizzle: DrizzleService;
};

function postSystemMessage(
  deps: OutboxChatSystemWriterDeps,
  args: Parameters<ChatSystemWriter['postSystemMessage']>[0],
): Promise<CommandChatMessage> {
  return write(
    deps,
    {
      ...args,
      messageId: args.messageId ?? randomUUID(),
      actorId: args.actorId ?? CHAT_SYSTEM_AUTHOR_ID,
    },
    CHAT_SYSTEM_MESSAGE_VERSION.posted,
  );
}

function updateSystemMessage(
  deps: OutboxChatSystemWriterDeps,
  args: CardArgs,
): Promise<CommandChatMessage> {
  return write(deps, args, CHAT_SYSTEM_MESSAGE_VERSION.updated);
}

async function write(
  deps: OutboxChatSystemWriterDeps,
  args: CardArgs,
  version: SystemCardUpsert['version'],
): Promise<CommandChatMessage> {
  const card: SystemCardUpsert = {
    messageId: args.messageId,
    roomId: args.roomId,
    actorId: args.actorId,
    username: args.username ?? CHAT_SYSTEM_AUTHOR_USERNAME,
    metadata: args.metadata,
    version,
  };
  await (args.tx === undefined
    ? deps.drizzle.db.transaction((tx) => emit(deps, tx, card))
    : emit(deps, args.tx, card));
  return {
    id: card.messageId,
    roomId: card.roomId,
    actorId: card.actorId,
    userId: card.actorId,
    username: card.username,
    content: '',
    type: 'system',
    metadata: card.metadata,
    isDeleted: false,
    createdAt: new Date().toISOString(),
  };
}

function emit(
  deps: OutboxChatSystemWriterDeps,
  tx: unknown,
  card: SystemCardUpsert,
): Promise<void> {
  return deps.events.emitInTransaction(tx, 'chat.system_message.upserted', card);
}

export function createOutboxChatSystemWriter(deps: OutboxChatSystemWriterDeps) {
  return {
    postSystemMessage: (args: Parameters<ChatSystemWriter['postSystemMessage']>[0]) =>
      postSystemMessage(deps, args),
    updateSystemMessage: (args: CardArgs) => updateSystemMessage(deps, args),
  } satisfies ChatSystemWriter;
}

export type OutboxChatSystemWriter = ReturnType<typeof createOutboxChatSystemWriter>;
