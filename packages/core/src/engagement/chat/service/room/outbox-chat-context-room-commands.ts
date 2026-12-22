import type { ChatContextRoomCommands } from '@openora/core/contracts';
import type { EventBus, DrizzleService } from '@openora/core/server';
import type { ContextRoomCommand } from './apply-context-room-command.js';

const NOTHING_AFTER_COMMIT = { afterCommit: async () => {} };

type OutboxChatContextRoomCommandsDeps = {
  events: EventBus;
  drizzle: DrizzleService;
};

function ensureRoom(
  deps: OutboxChatContextRoomCommandsDeps,
  { tx, ref, roomId, name, memberIds }: Parameters<ChatContextRoomCommands['ensureRoom']>[0],
) {
  return issue(deps, tx, { op: 'ensure', ref, roomId, name, memberIds });
}

function close(
  deps: OutboxChatContextRoomCommandsDeps,
  { tx, ref }: Parameters<ChatContextRoomCommands['close']>[0],
) {
  return issue(deps, tx, { op: 'close', ref });
}

function postSystemEvent(
  deps: OutboxChatContextRoomCommandsDeps,
  {
    tx,
    ref,
    messageId,
    code,
    params = {},
  }: Parameters<ChatContextRoomCommands['postSystemEvent']>[0],
) {
  return issue(deps, tx, {
    op: 'post_system_event',
    ref,
    messageId,
    metadata: { command: 'system_event', code, params },
  });
}

async function issue(
  deps: OutboxChatContextRoomCommandsDeps,
  tx: unknown,
  command: ContextRoomCommand,
) {
  await (tx === undefined
    ? deps.drizzle.db.transaction((t) => emit(deps, t, command))
    : emit(deps, tx, command));
  return NOTHING_AFTER_COMMIT;
}

function emit(
  deps: OutboxChatContextRoomCommandsDeps,
  tx: unknown,
  command: ContextRoomCommand,
): Promise<void> {
  return deps.events.emitInTransaction(tx, 'chat.context_room.command_issued', command);
}

export function createOutboxChatContextRoomCommands(deps: OutboxChatContextRoomCommandsDeps) {
  return {
    ensureRoom: (input: Parameters<ChatContextRoomCommands['ensureRoom']>[0]) =>
      ensureRoom(deps, input),
    close: (input: Parameters<ChatContextRoomCommands['close']>[0]) => close(deps, input),
    postSystemEvent: (input: Parameters<ChatContextRoomCommands['postSystemEvent']>[0]) =>
      postSystemEvent(deps, input),
  } satisfies ChatContextRoomCommands;
}

export type OutboxChatContextRoomCommands = ReturnType<typeof createOutboxChatContextRoomCommands>;
