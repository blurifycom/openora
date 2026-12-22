import * as z from 'zod';
import { EmptyJobPayloadSchema } from './moderation.js';
import { randomUUID } from 'node:crypto';
import {
  EVENT_BUS,
  DRIZZLE,
  type CoreTokenCatalog,
  type PluginContext,
  type TypedContainer,
} from '@openora/core/server';
import {
  type EventEnvelope,
  type JobQueueAdapter,
  JOB_QUEUE,
  queue,
  createCell,
  CHAT_REALTIME_TRANSPORT,
  ACCOUNT_READER,
  AUDIT_WRITER,
  UuidSchema,
} from '@openora/core/contracts';
import { createMembershipDeps, type MembershipDeps } from '../service/shared/deps.js';
import {
  handleAccountClosed,
  handleAccountReopened,
} from '../service/membership/handle-account-closed.js';
import { expireLapsedInvites } from '../service/membership/expire-lapsed-invites.js';
import { type RoomInviteDeps } from '../service/membership/room-invite-deps.js';
import { chatLogger } from '../service/shared/chat-logger.js';

const CHAT_ACCOUNT_CLOSED_QUEUE = queue('chat-account-closed');
const CHAT_ACCOUNT_REOPENED_QUEUE = queue('chat-account-reopened');
const CHAT_ROOM_INVITE_EXPIRY_QUEUE = queue('chat-room-invite-expiry');

type Ctx = PluginContext<CoreTokenCatalog>;
type Container = TypedContainer<CoreTokenCatalog>;

export const RETRY = { attempts: 5, backoff: { type: 'exponential', delayMs: 1000 } } as const;

const CHAT_ROOM_INVITE_EXPIRY_CRON = '0 * * * *';
const CHAT_ROOM_INVITE_EXPIRY_TIMEZONE = 'UTC';

const AccountClosedJobSchema = z.object({ userId: UuidSchema, closedAt: z.iso.datetime() });
const AccountReopenedJobSchema = z.object({ userId: UuidSchema });

const accountJobKey = (prefix: string, userId: string, envelope?: EventEnvelope) =>
  `${prefix}:${userId}:${envelope?.eventId ?? randomUUID()}`;

export function membershipDepsFrom(c: Container) {
  return createMembershipDeps(
    c.get(DRIZZLE),
    c.get(EVENT_BUS),
    c.get(AUDIT_WRITER),
    c.get(CHAT_REALTIME_TRANSPORT),
    c.get(ACCOUNT_READER),
  );
}

export function registerInviteExpiry(ctx: Ctx) {
  const bound = createCell<RoomInviteDeps | undefined>(undefined);
  ctx.jobs.worker({
    queue: CHAT_ROOM_INVITE_EXPIRY_QUEUE,
    schema: EmptyJobPayloadSchema,
    handler: async () => {
      const inviteDeps = bound.get();
      if (!inviteDeps) {
        chatLogger.warn('chat-room-invite-expiry sweep skipped - service not constructed');
        return;
      }
      const expired = await expireLapsedInvites(inviteDeps);
      if (expired > 0) {
        chatLogger.info({ expired }, 'chat room invites expired');
      }
    },
  });
  return (c: Container, deps: RoomInviteDeps, schedules: boolean) => {
    bound.set(deps);
    if (schedules) {
      void c
        .get(JOB_QUEUE)
        .schedule(
          CHAT_ROOM_INVITE_EXPIRY_QUEUE,
          'chat-room-invite-expiry.cron',
          {},
          { cron: CHAT_ROOM_INVITE_EXPIRY_CRON, timezone: CHAT_ROOM_INVITE_EXPIRY_TIMEZONE },
        )
        .catch((err: unknown) =>
          chatLogger.error({ err }, 'chat-room-invite-expiry schedule failed'),
        );
    }
  };
}

export function registerAccountLifecycle(ctx: Ctx) {
  const bound = createCell<{ membership: MembershipDeps; jobs: JobQueueAdapter } | undefined>(
    undefined,
  );

  const requireJobQueue = () => {
    const lifecycle = bound.get();
    if (!lifecycle) {
      throw new Error('chat job queue not bound yet');
    }
    return lifecycle.jobs;
  };

  const onAccountClosed = async (userId: string, envelope?: EventEnvelope) => {
    const closedAt = new Date();
    await requireJobQueue().enqueue(
      CHAT_ACCOUNT_CLOSED_QUEUE,
      { userId, closedAt: closedAt.toISOString() },
      { idempotencyKey: accountJobKey('chat-account-closed', userId, envelope), ...RETRY },
    );
  };

  const onAccountReopened = async (userId: string, envelope?: EventEnvelope) => {
    await requireJobQueue().enqueue(
      CHAT_ACCOUNT_REOPENED_QUEUE,
      { userId },
      { idempotencyKey: accountJobKey('chat-account-reopened', userId, envelope), ...RETRY },
    );
  };

  for (const topic of ['player.account.closed', 'identity.user.deactivated'] as const) {
    ctx.events.on(topic, (payload, envelope) => onAccountClosed(payload.userId, envelope));
  }
  for (const topic of ['player.account.reopened', 'identity.user.reactivated'] as const) {
    ctx.events.on(topic, (payload, envelope) => onAccountReopened(payload.userId, envelope));
  }

  ctx.jobs.worker({
    queue: CHAT_ACCOUNT_CLOSED_QUEUE,
    schema: AccountClosedJobSchema,
    handler: async ({ payload }) => {
      const lifecycle = bound.get();
      if (!lifecycle) {
        throw new Error('chat account-closed: service not constructed yet');
      }
      await handleAccountClosed(lifecycle.membership, {
        userId: payload.userId,
        closedAt: new Date(payload.closedAt),
      });
    },
    onDeadLetter: (jobCtx, error) => {
      chatLogger.error(
        { err: error, userId: jobCtx.payload.userId, jobId: jobCtx.id },
        'chat account-closed handling exhausted retries',
      );
    },
  });

  ctx.jobs.worker({
    queue: CHAT_ACCOUNT_REOPENED_QUEUE,
    schema: AccountReopenedJobSchema,
    handler: async ({ payload }) => {
      const lifecycle = bound.get();
      if (!lifecycle) {
        throw new Error('chat account-reopened: service not constructed yet');
      }
      await handleAccountReopened(lifecycle.membership, { userId: payload.userId });
    },
    onDeadLetter: (jobCtx, error) => {
      chatLogger.error(
        { err: error, userId: jobCtx.payload.userId, jobId: jobCtx.id },
        'chat account-reopened handling exhausted retries',
      );
    },
  });

  return (c: Container, membershipDeps: MembershipDeps) => {
    bound.set({ membership: membershipDeps, jobs: c.get(JOB_QUEUE) });
  };
}
