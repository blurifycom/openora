import * as z from 'zod';
import {
  HOUR_MS,
  AUDIT_WRITER,
  IDENTITY_READER,
  JOB_QUEUE,
  PLAYER_ACCOUNT_MANAGER_READER,
  PLAYER_RANK_READER,
  RG_EXCLUSION_READER,
  SUPPORT_CHAT_PROVIDER,
  UuidSchema,
  WALLET_READER,
  queue,
  createCell,
  type DomainEventName,
  type JobQueueAdapter,
  type Uuid,
} from '@openora/core/contracts';
import {
  DRIZZLE,
  EVENT_BUS,
  optionalPort,
  type CoreTokenCatalog,
  type DrizzleService,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import { supportChatLogger, type SupportChatDeps } from '../service/open-session.service.js';
import { hasLinkedCustomer, syncSupportCustomer } from '../service/sync-customer.service.js';

type PluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

const SYNC_QUEUE = queue('support-chat.sync-customer');
const SyncJobSchema = z.object({ userId: UuidSchema });
const SYNC_ENQUEUE_OPTIONS = {
  attempts: 10,
  backoff: { type: 'exponential', delayMs: 30_000 },
} as const;
const RESYNC_EVERY_MS = HOUR_MS;
const RESYNC_RETRY_PAUSE_MS = 1_000;

const SYNC_TOPICS = [
  'support_chat.customer.linked',
  'rg.self_exclusion.activated',
  'rg.self_exclusion.lifted',
  'rg.cooling_off.activated',
  'rg.cooling_off.expired',
  'rg.cooling_off.lifted',
  'player.status.changed',
  'player.account.closed',
  'player.account.reopened',
  'compliance.kyc.updated',
  'promo.rank.changed',
  'identity.email.changed',
  'player.account_manager.changed',
] as const satisfies readonly DomainEventName[];

function registerSyncWorker(
  ctx: PluginContext,
  sessionDeps: () => SupportChatDeps | null,
  scheduleResync: (userId: Uuid) => Promise<void>,
) {
  ctx.jobs.worker({
    queue: SYNC_QUEUE,
    schema: SyncJobSchema,
    handler: async ({ payload, attempt }) => {
      const session = sessionDeps();
      if (!session) {
        supportChatLogger.warn(
          { userId: payload.userId, attempt },
          'support-chat sync attempt failed - no SUPPORT_CHAT_PROVIDER bound in this process',
        );
        throw new Error('support-chat sync needs a SUPPORT_CHAT_PROVIDER, none bound here');
      }
      await syncSupportCustomer(session, payload.userId).catch((err: unknown) => {
        supportChatLogger.warn(
          { err, userId: payload.userId, attempt },
          'support-chat sync attempt failed',
        );
        throw err;
      });
    },
    onDeadLetter: async ({ payload, id }, error) => {
      supportChatLogger.error(
        { err: error, userId: payload.userId, jobId: id },
        'support-chat sync gave up - support may see stale context until the hourly resync lands',
      );
      await scheduleResync(payload.userId)
        .catch(async () => {
          await new Promise((resolve) => setTimeout(resolve, RESYNC_RETRY_PAUSE_MS));
          await scheduleResync(payload.userId);
        })
        .catch((err: unknown) =>
          supportChatLogger.error(
            { err, userId: payload.userId },
            'support-chat resync not scheduled - support may see stale context until the next refresh',
          ),
        );
    },
  });
}

function buildSessionDeps(
  c: TypedContainer<CoreTokenCatalog>,
  drizzle: DrizzleService,
  scheduleSync: SupportChatDeps['scheduleSync'],
): SupportChatDeps | null {
  if (!c.has(SUPPORT_CHAT_PROVIDER)) {
    supportChatLogger.warn(
      'no SUPPORT_CHAT_PROVIDER bound - /support-chat/session and /support-chat/tickets answer not configured',
    );
    return null;
  }
  const provider = c.get(SUPPORT_CHAT_PROVIDER);
  if (!provider.createTicket) {
    supportChatLogger.warn(
      'SUPPORT_CHAT_PROVIDER has no createTicket - /support-chat/tickets answers not configured',
    );
  }
  return {
    drizzle,
    audit: c.get(AUDIT_WRITER),
    events: c.get(EVENT_BUS),
    identityReader: c.get(IDENTITY_READER),
    walletReader: c.get(WALLET_READER),
    rankReader: c.get(PLAYER_RANK_READER),
    rgExclusionReader: c.get(RG_EXCLUSION_READER),
    accountManagerReader: optionalPort(c, PLAYER_ACCOUNT_MANAGER_READER),
    provider,
    scheduleSync,
  };
}

export function registerSupportSync(ctx: PluginContext) {
  const boundQueue = createCell<JobQueueAdapter | null>(null);
  const boundDrizzle = createCell<DrizzleService | null>(null);
  const boundSession = createCell<SupportChatDeps | null>(null);

  const scheduleSync = async (userId: Uuid) => {
    const jobQueue = boundQueue.get();
    if (!jobQueue) {
      throw new Error('support-chat job queue not bound yet');
    }
    await jobQueue.enqueue(SYNC_QUEUE, { userId }, SYNC_ENQUEUE_OPTIONS);
  };

  const scheduleResync = async (userId: Uuid) => {
    const jobQueue = boundQueue.get();
    if (!jobQueue) {
      throw new Error('support-chat job queue not bound yet');
    }
    const slot = Math.floor(Date.now() / RESYNC_EVERY_MS) + 1;
    await jobQueue.enqueue(
      SYNC_QUEUE,
      { userId },
      {
        attempts: 1,
        delayMs: slot * RESYNC_EVERY_MS - Date.now(),
        idempotencyKey: `support-chat-resync:${userId}:${slot}`,
      },
    );
  };

  registerSyncWorker(ctx, boundSession.get, scheduleResync);

  for (const topic of SYNC_TOPICS) {
    ctx.events.on(topic, async ({ userId }) => {
      const drizzle = boundDrizzle.get();
      if (!boundQueue.get() || !drizzle) {
        throw new Error(`support-chat refresh for '${topic}' - job queue not bound yet`);
      }
      if (!(await hasLinkedCustomer(drizzle, userId))) {
        return;
      }
      await scheduleSync(userId);
    });
  }

  return (c: TypedContainer<CoreTokenCatalog>) => {
    boundQueue.set(c.get(JOB_QUEUE));
    const drizzle = c.get(DRIZZLE);
    boundDrizzle.set(drizzle);
    const session = buildSessionDeps(c, drizzle, scheduleSync);
    boundSession.set(session);
    return session;
  };
}
