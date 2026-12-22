import { RETRY } from './membership.js';
import * as z from 'zod';
import { EmptyJobPayloadSchema } from './moderation.js';
import {
  EVENT_BUS,
  DRIZZLE,
  type CoreTokenCatalog,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import {
  type ChatContextRooms,
  type JobQueueAdapter,
  isoDay,
  JOB_QUEUE,
  queue,
  CHAT_REALTIME_TRANSPORT,
  CHAT_SYSTEM_WRITER,
  CHAT_CONTEXT_ROOMS,
  ACCOUNT_READER,
  AUDIT_WRITER,
  UuidSchema,
} from '@openora/core/contracts';
import { listDueRooms, purgeRoom, type RoomPurgeDeps } from '../service/room/purge-room.js';
import { applyContextRoomCommand } from '../service/room/apply-context-room-command.js';
import {
  addContextRoomMember,
  removeContextRoomMember,
} from '../service/room/add-context-room-member.js';
import {
  closeContextRoom,
  ensureContextRoom,
  findContextRoom,
  postContextRoomEvent,
} from '../service/room/ensure-context-room.js';
import { type ContextRoomDeps } from '../service/room/write-context-room.js';
import { chatLogger } from '../service/shared/chat-logger.js';

const CHAT_ROOM_PURGE_SCAN_QUEUE = queue('chat-room-purge-scan');
const CHAT_ROOM_PURGE_QUEUE = queue('chat-room-purge');

type Ctx = PluginContext<CoreTokenCatalog>;
type Container = TypedContainer<CoreTokenCatalog>;

const CHAT_ROOM_PURGE_CRON = '15 3 * * *';
const CHAT_ROOM_PURGE_TIMEZONE = 'UTC';
const CHAT_ROOM_PURGE_BATCH = 500;

const RoomPurgeJobSchema = z.object({ roomId: UuidSchema });

export function createChatContextRooms(deps: ContextRoomDeps): ChatContextRooms {
  return {
    ensureRoom: (input) => ensureContextRoom(deps, input),
    findRoom: (ref, tx) => findContextRoom(deps, ref, tx),
    addMember: (input) => addContextRoomMember(deps, input),
    removeMember: (input) => removeContextRoomMember(deps, input),
    close: (input) => closeContextRoom(deps, input),
    postSystemEvent: (input) => postContextRoomEvent(deps, input),
  };
}

export function contextRoomDepsFrom(c: Container) {
  return {
    drizzle: c.get(DRIZZLE),
    audit: c.get(AUDIT_WRITER),
    events: c.get(EVENT_BUS),
    accounts: c.get(ACCOUNT_READER),
    transport: c.get(CHAT_REALTIME_TRANSPORT),
    systemWriter: c.get(CHAT_SYSTEM_WRITER),
  };
}

export function registerContextRoomCommands(ctx: Ctx) {
  let bound: Parameters<typeof applyContextRoomCommand>[1] | undefined;
  ctx.events.on('chat.context_room.command_issued', async (command, envelope) => {
    if (!bound) {
      throw new Error('chat context room command: service not constructed yet');
    }
    await applyContextRoomCommand(command, bound, envelope && new Date(envelope.occurredAt));
  });
  return (c: Container) => {
    bound = {
      drizzle: c.get(DRIZZLE),
      rooms: c.get(CHAT_CONTEXT_ROOMS),
      cards: { drizzle: c.get(DRIZZLE), transport: c.get(CHAT_REALTIME_TRANSPORT) },
    };
  };
}

export function registerRoomPurge(ctx: Ctx) {
  let bound: { purge: RoomPurgeDeps; jobs: JobQueueAdapter } | undefined;

  ctx.jobs.worker({
    queue: CHAT_ROOM_PURGE_SCAN_QUEUE,
    schema: EmptyJobPayloadSchema,
    handler: async () => {
      if (!bound) {
        throw new Error('chat room purge: service not constructed yet');
      }
      const { purge, jobs } = bound;
      const due = await listDueRooms(purge, CHAT_ROOM_PURGE_BATCH);
      const tick = isoDay(new Date());
      for (const roomId of due) {
        await jobs
          .enqueue(
            CHAT_ROOM_PURGE_QUEUE,
            { roomId },
            { idempotencyKey: `chat-room-purge:${roomId}:${tick}`, ...RETRY },
          )
          .catch((err: unknown) =>
            chatLogger.error({ err, roomId }, 'chat-room-purge enqueue failed'),
          );
      }
      chatLogger.info({ count: due.length }, 'chat room purge dispatched');
    },
    onDeadLetter: (jobCtx, error) => {
      chatLogger.error({ err: error, jobId: jobCtx.id }, 'chat room purge scan failed');
    },
  });

  ctx.jobs.worker({
    queue: CHAT_ROOM_PURGE_QUEUE,
    schema: RoomPurgeJobSchema,
    handler: async ({ payload }) => {
      if (!bound) {
        throw new Error('chat room purge: service not constructed yet');
      }
      await purgeRoom(bound.purge, payload.roomId);
    },
    onDeadLetter: (jobCtx, error) => {
      chatLogger.error(
        { err: error, roomId: jobCtx.payload.roomId, jobId: jobCtx.id },
        'chat room purge exhausted retries',
      );
    },
  });

  return (c: Container, schedules: boolean) => {
    const jobs = c.get(JOB_QUEUE);
    bound = {
      jobs,
      purge: {
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        transport: c.get(CHAT_REALTIME_TRANSPORT),
        audit: c.get(AUDIT_WRITER),
      },
    };
    if (schedules) {
      void jobs
        .schedule(
          CHAT_ROOM_PURGE_SCAN_QUEUE,
          'chat-room-purge.cron',
          {},
          { cron: CHAT_ROOM_PURGE_CRON, timezone: CHAT_ROOM_PURGE_TIMEZONE },
        )
        .catch((err: unknown) => chatLogger.error({ err }, 'chat-room-purge schedule failed'));
    }
  };
}
