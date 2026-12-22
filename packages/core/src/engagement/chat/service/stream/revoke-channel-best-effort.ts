import { eq } from 'drizzle-orm';
import {
  type RealtimeTransport,
  type Uuid,
  chatChannel,
  GLOBAL_CHAT_ROOM_ID,
} from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { chatRoom } from '../../schema/index.js';
import { chatLogger } from '../shared/chat-logger.js';

export const ROOM_REVOKE_CONCURRENCY = 10;

export async function revokeChannelBestEffort(
  transport: RealtimeTransport | undefined,
  userId: Uuid,
  roomId: Uuid | null,
): Promise<void> {
  try {
    await transport?.revokeUserFromChannel?.(userId, chatChannel(roomId));
  } catch (err: unknown) {
    chatLogger.error({ err, roomId, userId }, 'chat room channel revoke failed');
  }
}

export async function revokeRoomChannelBestEffort(
  db: DrizzleDb,
  transport: RealtimeTransport | undefined,
  userId: Uuid,
  roomId: Uuid,
): Promise<void> {
  const channelRoomId = await channelRoomIdOf(db, userId, roomId);
  await revokeChannelBestEffort(transport, userId, channelRoomId);
}

async function channelRoomIdOf(db: DrizzleDb, userId: Uuid, roomId: Uuid): Promise<Uuid | null> {
  try {
    const [room] = await db
      .select({ slug: chatRoom.slug })
      .from(chatRoom)
      .where(eq(chatRoom.id, roomId))
      .limit(1);
    return room?.slug === GLOBAL_CHAT_ROOM_ID ? null : roomId;
  } catch (err: unknown) {
    chatLogger.error({ err, roomId, userId }, 'chat room channel lookup failed');
    return roomId;
  }
}
