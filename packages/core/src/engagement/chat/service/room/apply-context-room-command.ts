import {
  type DomainEventPayload,
  type ChatContextRooms,
  CHAT_SYSTEM_AUTHOR_ID,
  CHAT_SYSTEM_AUTHOR_USERNAME,
  CHAT_SYSTEM_MESSAGE_VERSION,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { type SystemCardDeps, applySystemCard } from '../message/apply-system-card.js';
import {
  ChatContextRoomIdConflictError,
  ChatContextRoomNotFoundError,
  ChatSystemCardRefusedError,
} from '../shared/shared.errors.js';

export type ContextRoomCommand = DomainEventPayload<'chat.context_room.command_issued'>;

type ContextRoomCommandDeps = {
  drizzle: DrizzleService;
  rooms: ChatContextRooms;
  cards: SystemCardDeps;
};

export async function applyContextRoomCommand(
  command: ContextRoomCommand,
  { drizzle, rooms, cards }: ContextRoomCommandDeps,
  issuedAt?: Date,
): Promise<void> {
  const { ref } = command;
  switch (command.op) {
    case 'ensure': {
      const ensured = await drizzle.db.transaction(async (tx) => {
        const write = await rooms.ensureRoom({ ...command, tx });
        if (write.room.id !== command.roomId) {
          throw new ChatContextRoomIdConflictError(ref, write.room.id, command.roomId);
        }
        return write;
      });
      await ensured.afterCommit();
      return;
    }
    case 'close':
      await rooms.close({ ref });
      return;
    case 'post_system_event': {
      const room = await rooms.findRoom(ref);
      if (!room) {
        throw new ChatContextRoomNotFoundError(ref);
      }
      const outcome = await applySystemCard(
        cards,
        {
          messageId: command.messageId,
          roomId: room.id,
          actorId: CHAT_SYSTEM_AUTHOR_ID,
          username: CHAT_SYSTEM_AUTHOR_USERNAME,
          metadata: command.metadata,
          version: CHAT_SYSTEM_MESSAGE_VERSION.posted,
        },
        issuedAt,
      );
      if (outcome === 'conflict' || outcome === 'room-gone') {
        throw new ChatSystemCardRefusedError(command.messageId, outcome);
      }
      return;
    }
  }
}
