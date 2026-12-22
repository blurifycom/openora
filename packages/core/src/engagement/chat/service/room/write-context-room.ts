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
  createCell,
} from '@openora/core/contracts';
import {
  type DrizzleService,
  type EventBus,
  type DrizzleTx,
  withAdvisoryXactLock,
} from '@openora/core/server';
import { chatRoom } from '../../schema/index.js';
import { chatLogger } from '../shared/chat-logger.js';
import { chatLocks } from '../shared/chat-locks.js';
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

export type ContextRoomOutcome<T> = { result: T; effects: readonly Effect[] };

export async function writeContextRoom<T extends object>(
  deps: ContextRoomDeps,
  tx: unknown,
  fn: (t: DrizzleTx) => Promise<ContextRoomOutcome<T>>,
): Promise<ChatContextRoomWrite<T>> {
  const { result, effects } = tx
    ? await fn(tx as DrizzleTx)
    : await deps.drizzle.db.transaction((t) => fn(t));
  const pending = createCell<Promise<void> | undefined>(undefined);
  const afterCommit = () => {
    const running = pending.get() ?? runEffects(effects);
    pending.set(running);
    return running;
  };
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
  return withAdvisoryXactLock(t, chatLocks.room(room.id), () => fn(room));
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
