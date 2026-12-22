import { and, eq, isNull } from 'drizzle-orm';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import type { ChatRoom } from '../../contract/index.js';
import { chatRoom } from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';
import { ChatRoomNotFoundError } from '../shared/shared.errors.js';

export function adminRoomWrite<T>(
  deps: ChatDeps,
  roomId: ChatRoom['id'],
  write: (tx: DrizzleTx) => Promise<T>,
) {
  return deps.drizzle.db.transaction(async (tx) => {
    findOneOrThrow(
      await tx
        .select({ id: chatRoom.id })
        .from(chatRoom)
        .where(
          and(eq(chatRoom.id, roomId), eq(chatRoom.isPublic, true), isNull(chatRoom.deletedAt)),
        )
        .for('share'),
      new ChatRoomNotFoundError(roomId),
    );
    return write(tx);
  });
}
