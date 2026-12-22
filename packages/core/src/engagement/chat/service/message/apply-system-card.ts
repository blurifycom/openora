import { eq } from 'drizzle-orm';
import {
  type DomainEventPayload,
  type RealtimeTransport,
  GLOBAL_CHAT_ROOM_ID,
} from '@openora/core/contracts';
import type { DrizzleService, DrizzleTx } from '@openora/core/server';
import { chatMessage, chatRoom } from '../../schema/index.js';
import { publishChatEvent } from '../stream/publish-chat-event.js';
import { toWrittenSystemMessage } from './post-system-message.js';

export type SystemCardUpsert = DomainEventPayload<'chat.system_message.upserted'>;

type StoredCard = Pick<typeof chatMessage.$inferSelect, 'roomId' | 'userId' | 'type' | 'version'>;

export type SystemCardOutcome = 'inserted' | 'updated' | 'stale' | 'conflict' | 'room-gone';

export function resolveSystemCardWrite(
  stored: StoredCard,
  incoming: Pick<SystemCardUpsert, 'roomId' | 'actorId' | 'version'>,
): 'updated' | 'stale' | 'conflict' {
  if (
    stored.type !== 'system' ||
    stored.roomId !== incoming.roomId ||
    stored.userId !== incoming.actorId
  ) {
    return 'conflict';
  }
  return incoming.version > stored.version ? 'updated' : 'stale';
}

export type SystemCardDeps = {
  drizzle: DrizzleService;
  transport: RealtimeTransport;
};

export async function applySystemCard(
  deps: SystemCardDeps,
  card: SystemCardUpsert,
  postedAt?: Date,
): Promise<SystemCardOutcome> {
  const { outcome, record } = await writeSystemCard(deps, card, postedAt);
  if (record) {
    publishChatEvent(deps.transport, record.roomId, toWrittenSystemMessage(record, card.metadata));
  }
  return outcome;
}

async function findCardRoom(tx: DrizzleTx, roomId: SystemCardUpsert['roomId']) {
  if (roomId === null) {
    return { roomId };
  }
  const [room] = await tx
    .select({ slug: chatRoom.slug, deletedAt: chatRoom.deletedAt })
    .from(chatRoom)
    .where(eq(chatRoom.id, roomId))
    .limit(1);
  if (!room || room.deletedAt !== null) {
    return null;
  }
  return { roomId: room.slug === GLOBAL_CHAT_ROOM_ID ? null : roomId };
}

function writeSystemCard(
  deps: SystemCardDeps,
  card: SystemCardUpsert,
  postedAt: Date | undefined,
): Promise<{ outcome: SystemCardOutcome; record?: typeof chatMessage.$inferSelect }> {
  return deps.drizzle.db.transaction(async (tx) => {
    const target = await findCardRoom(tx, card.roomId);
    if (!target) {
      return { outcome: 'room-gone' };
    }
    const { roomId } = target;
    const [inserted] = await tx
      .insert(chatMessage)
      .values({
        id: card.messageId,
        roomId,
        userId: card.actorId,
        username: card.username,
        content: '',
        type: 'system',
        metadata: card.metadata,
        version: card.version,
        createdAt: postedAt,
      })
      .onConflictDoNothing({ target: chatMessage.id })
      .returning();
    if (inserted) {
      return { outcome: 'inserted', record: inserted };
    }
    const [stored] = await tx
      .select({
        roomId: chatMessage.roomId,
        userId: chatMessage.userId,
        type: chatMessage.type,
        version: chatMessage.version,
      })
      .from(chatMessage)
      .where(eq(chatMessage.id, card.messageId))
      .for('update');
    if (!stored) {
      throw new Error(`chat system card ${card.messageId} vanished mid-upsert`);
    }
    const outcome = resolveSystemCardWrite(stored, { ...card, roomId });
    if (outcome !== 'updated') {
      return { outcome };
    }
    const [updated] = await tx
      .update(chatMessage)
      .set({ metadata: card.metadata, version: card.version })
      .where(eq(chatMessage.id, card.messageId))
      .returning();
    return { outcome, record: updated };
  });
}
