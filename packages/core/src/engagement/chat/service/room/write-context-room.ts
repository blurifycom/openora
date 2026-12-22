import { eq } from 'drizzle-orm';
import {
  type ChatContextRoom,
  type AuditWritePort,
  type AccountReader,
  type RealtimeTransport,
  type ChatSystemWriter,
  type ChatContextRoomWrite,
  ChatContextRefSchema,
  type Uuid,
  chatChannel,
} from '@openora/core/contracts';
import {
  type DrizzleService,
  type EventBus,
  type DrizzleTx,
  withAdvisoryXactLock,
} from '@openora/core/server';
import { chatRoom } from '../../schema/index.js';
import { chatLogger } from '../shared/chat-logger.js';
import { chatRoomLockKey } from '../shared/chat-room-lock-key.js';
import { ChatContextRoomNotFoundError } from '../shared/shared.errors.js';

export type Effect = () => Promise<void>;

type ContextRoomRecord = typeof chatRoom.$inferSelect;

async function runEffects(effects: readonly Effect[]) {
  for (const effect of effects) {
    await effect();
  }
}

export function toContextRoom(
  record: ContextRoomRecord,
  ref: string,
  closed: boolean,
): ChatContextRoom {
  return {
    id: record.id,
    ref,
    name: record.name,
    closed,
    createdAt: record.createdAt.toISOString(),
  };
}

export type ContextRoomDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  accounts: AccountReader;
  transport: RealtimeTransport;
  systemWriter: ChatSystemWriter;
};

export async function writeContextRoom<T extends object>(
  deps: ContextRoomDeps,
  tx: unknown,
  fn: (t: DrizzleTx, effects: Effect[]) => Promise<T>,
): Promise<ChatContextRoomWrite<T>> {
  const effects: Effect[] = [];
  const result = tx
    ? await fn(tx as DrizzleTx, effects)
    : await deps.drizzle.db.transaction((t) => fn(t, effects));
  let pending: Promise<void> | undefined;
  const afterCommit = () => (pending ??= runEffects(effects));
  if (!tx) {
    await afterCommit();
  }
  return { ...result, afterCommit };
}

export async function withContextRoom<T>(
  t: DrizzleTx,
  ref: string,
  fn: (room: ContextRoomRecord) => Promise<T>,
) {
  const [room] = await t
    .select()
    .from(chatRoom)
    .where(eq(chatRoom.contextRef, ChatContextRefSchema.parse(ref)))
    .limit(1);
  if (!room || room.deletedAt) {
    throw new ChatContextRoomNotFoundError(ref);
  }
  return withAdvisoryXactLock(t, chatRoomLockKey(room.id), () => fn(room));
}

export async function signalContextRoom(
  deps: ContextRoomDeps,
  roomId: Uuid,
  name: string,
  payload: unknown,
) {
  try {
    await deps.transport.signal?.(chatChannel(roomId), name, payload);
  } catch (err: unknown) {
    chatLogger.error({ err, roomId, name }, 'chat context room signal failed');
  }
}

export async function publishContextRoomEffects(
  deps: ContextRoomDeps,
  roomId: Uuid,
  message: unknown,
) {
  try {
    await deps.transport.publish(chatChannel(roomId), message);
  } catch (err: unknown) {
    chatLogger.error({ err, roomId }, 'chat context room publish failed');
  }
}
