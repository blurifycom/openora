import { and, eq } from 'drizzle-orm';
import { GLOBAL_CHAT_ROOM_ID } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import type { ChatRoom } from '../../contract/index.js';
import { chatRoom } from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';

export function isGlobalRoom(room: { slug: string }) {
  return room.slug === GLOBAL_CHAT_ROOM_ID;
}

export async function isGlobalRoomId(
  deps: ChatDeps,
  roomId: ChatRoom['id'],
  db: DrizzleDb | DrizzleTx = deps.drizzle.db,
) {
  const [room] = await db
    .select({ id: chatRoom.id })
    .from(chatRoom)
    .where(and(eq(chatRoom.id, roomId), eq(chatRoom.slug, GLOBAL_CHAT_ROOM_ID)))
    .limit(1);
  return room !== undefined;
}
