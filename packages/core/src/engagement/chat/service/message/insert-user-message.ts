import { eq, and } from 'drizzle-orm';
import {
  type Uuid,
  ChatContextSendDecisionSchema,
  ChatContextSendDeniedError,
} from '@openora/core/contracts';
import type { User } from '@openora/core/pam/schema/identity';
import { withAdvisoryXactLock, type DrizzleTx, withAdvisoryXactLocks } from '@openora/core/server';
import {
  chatRoom,
  chatMessage,
  chatRoomConfiguration,
  chatRoomMember,
} from '../../schema/index.js';
import type { ChatDeps } from '../shared/deps.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import { ChatPlayerMutedError, ChatRoomNotMemberError } from '../shared/shared.errors.js';
import { type SendThrottle, assertSendWindowElapsed } from './send-throttle.js';

type SendRoom = Pick<typeof chatRoom.$inferSelect, 'id' | 'isPublic' | 'kind' | 'contextRef'>;

export async function insertUserMessage(
  deps: ChatDeps,
  values: typeof chatMessage.$inferInsert & { roomId: Uuid | null },
  throttle: SendThrottle | null,
  room: SendRoom | null = null,
) {
  if (!throttle && !room) {
    const [record] = await deps.drizzle.db.insert(chatMessage).values(values).returning();
    return record;
  }
  return deps.drizzle.db.transaction(async (t) => {
    if (room) {
      await assertRoomStillAcceptsSender(t, room, values.userId);
      await assertContextSendAllowed(deps, t, room, values.userId);
    }
    if (!throttle) {
      const [record] = await t.insert(chatMessage).values(values).returning();
      return record;
    }
    return withAdvisoryXactLock(t, `chat-send:${values.userId}`, async () => {
      await assertSendWindowElapsed(deps, t, values.userId, throttle);
      const [record] = await t.insert(chatMessage).values(values).returning();
      return record;
    });
  });
}

function assertRoomStillAcceptsSender(t: DrizzleTx, room: SendRoom, userId: User['id']) {
  return withAdvisoryXactLocks(
    t,
    [chatRoomLockKey(room.id)],
    async () => {
      const [config] = await t
        .select({ readOnlyMode: chatRoomConfiguration.readOnlyMode })
        .from(chatRoomConfiguration)
        .where(eq(chatRoomConfiguration.roomId, room.id))
        .limit(1);
      if (config?.readOnlyMode) {
        throw new ChatPlayerMutedError(null, 'read_only');
      }
      if (room.isPublic) {
        return;
      }
      const [member] = await t
        .select({ id: chatRoomMember.id })
        .from(chatRoomMember)
        .where(and(eq(chatRoomMember.roomId, room.id), eq(chatRoomMember.userId, userId)))
        .limit(1);
      if (!member) {
        throw new ChatRoomNotMemberError(room.id);
      }
    },
    'shared',
  );
}

async function assertContextSendAllowed(
  deps: ChatDeps,
  t: DrizzleTx,
  room: SendRoom,
  userId: User['id'],
) {
  if (room.kind !== 'context' || room.contextRef === null) {
    return;
  }
  const decision = ChatContextSendDecisionSchema.parse(
    await deps.contextSendPolicy.check({
      userId,
      roomId: room.id,
      contextRef: room.contextRef,
      tx: t,
    }),
  );
  if (!decision.allowed) {
    throw new ChatContextSendDeniedError(decision.reason);
  }
}
