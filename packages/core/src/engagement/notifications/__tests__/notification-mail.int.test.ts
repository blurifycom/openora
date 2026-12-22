import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  IDENTITY_READER,
  JOB_QUEUE,
  MAIL_DISPATCH,
  PLAY_ELIGIBILITY,
  REALTIME_TRANSPORT,
  type EmailMessage,
  type MailTemplate,
} from '@openora/core/contracts';
import {
  createBullMqJobQueue,
  type BullMqJobQueue,
  createContainer,
  DRIZZLE,
  EVENT_BUS,
  createModuleRegistry,
  type HostModuleRegistry,
  type CoreTokenCatalog,
} from '@openora/core/server';
import {
  MAIL_SEND_QUEUE,
  EncryptedMailSendJobSchema,
  createMailService,
  type MailService,
} from '@openora/core/mail';
import { user } from '@openora/core/pam/schema/identity';
import { engagementFlowHarness } from '../../../testing/engagement-flow-harness.js';
import {
  createTestDb,
  createTestRedis,
  redisUrlForWorker,
  type TestDb,
  type TestRedis,
} from '../../../testing/real-infra.js';
import { seedUser } from '../../../testing/seed-player.js';
import notifications from '../plugin.js';
import { notification } from '../schema/index.js';

let db: TestDb;
let redis: TestRedis;
let harness: ReturnType<typeof engagementFlowHarness>;
let jobs: BullMqJobQueue;
let mailJobs: Queue<{ payload: unknown; meta: { idempotencyKey?: string } }>;
let mail: MailService;
let registry: HostModuleRegistry<CoreTokenCatalog>;

const send = vi.fn<(message: EmailMessage) => Promise<void>>().mockResolvedValue(undefined);
const render = vi.fn((template: MailTemplate, _locale: string, recipient?: string | null) => ({
  subject: template.key,
  html: '',
  text: recipient ?? '',
}));

beforeAll(async () => {
  db = await createTestDb();
  redis = await createTestRedis();
  harness = engagementFlowHarness(db, redis);
  const { audit, directory, eligibility, events, identity, realtime } = harness;
  const url = redisUrlForWorker();
  jobs = createBullMqJobQueue(url);
  mailJobs = new Queue(MAIL_SEND_QUEUE, { connection: { url } });
  mail = createMailService({
    sender: { send },
    renderer: { render },
    directory,
    jobQueue: jobs,
    audit,
    encryptionSecret: randomUUID(),
    playEligibility: eligibility,
  });
  const container = createContainer<CoreTokenCatalog>();
  container.register(DRIZZLE, () => db.drizzle);
  container.register(EVENT_BUS, () => events);
  container.register(IDENTITY_READER, () => identity);
  container.register(JOB_QUEUE, () => jobs);
  container.register(MAIL_DISPATCH, () => ({
    toUser: (input) => mail.enqueueToUser(input),
    toAddress: (input) => mail.enqueueToAddress(input),
  }));
  container.register(PLAY_ELIGIBILITY, () => eligibility);
  container.register(REALTIME_TRANSPORT, () => realtime);
  registry = createModuleRegistry(container);
  notifications.register(registry);
  const factory = registry.routers.getAll().get('notifications');
  if (!factory) {
    throw new Error('Notifications router is missing');
  }
  factory(container, { mounted: false });
});

afterAll(async () => {
  await Promise.all([mailJobs?.close(), jobs?.close(), harness?.close(), db?.drop()]);
  await redis?.quit();
});

async function runNotificationJob(name: string, payload: object) {
  const worker = registry.jobs.getAll().find(({ queue }) => queue === name);
  if (!worker) {
    throw new Error(`Missing worker for ${name}`);
  }
  await worker.handler({
    id: randomUUID(),
    name: worker.queue,
    payload: worker.schema.parse(payload),
    attempt: 1,
    enqueuedAt: new Date(),
    meta: {},
  });
}

async function deliverMail(key: string) {
  const job = await mailJobs.getJob(key.replaceAll(':', '%3A'));
  if (!job) {
    throw new Error(`Missing queued mail for ${key}`);
  }
  await mail.deliverEncrypted(EncryptedMailSendJobSchema.parse(job.data.payload));
  await job.remove();
}

describe('notification mail', () => {
  it('delivers a required KYC notice when the player opted out of security alerts', async () => {
    const account = await seedUser(db, { loginWithdrawalAlertsEnabled: false });
    const eventId = randomUUID();
    await runNotificationJob('security-alert-dispatch', {
      userId: account.id,
      occurredAt: new Date().toISOString(),
      eventId,
    });
    expect(await mailJobs.getJob(`security-alert-mail%3A${eventId}`)).toBeUndefined();

    await runNotificationJob('kyc-resubmission-notify', {
      userId: account.id,
      reason: 'Unclear document',
      tier: 'basic',
      eventId,
    });
    await deliverMail(`notifications-mail:${eventId}`);
    expect(send.mock.calls.map(([message]) => message)).toContainEqual(
      expect.objectContaining({ to: account.email, subject: 'kycResubmissionRequested' }),
    );

    const rows = await db.drizzle.db
      .select({ userId: notification.userId, type: notification.type })
      .from(notification)
      .where(eq(notification.eventId, eventId));
    expect(rows).toEqual([{ userId: account.id, type: 'kyc.resubmission_requested' }]);
  });

  it('keeps the original welcome eligibility and rechecks restrictions when sending', async () => {
    const [blockedAtQueue, blockedAtSend, alwaysEligible] = await Promise.all([
      seedUser(db, { rgBlocked: true }),
      seedUser(db),
      seedUser(db),
    ]);
    const [onVerified] = registry.events.getAll().get('identity.email.verified') ?? [];
    if (!onVerified) {
      throw new Error('Email verification handler is missing');
    }

    const accounts = [blockedAtQueue, blockedAtSend, alwaysEligible];
    await Promise.all(accounts.map(({ id }) => onVerified.handler({ userId: id, playerId: null })));
    await db.drizzle.db.transaction(async (tx) => {
      await tx.update(user).set({ rgBlocked: false }).where(eq(user.id, blockedAtQueue.id));
      await tx.update(user).set({ rgBlocked: true }).where(eq(user.id, blockedAtSend.id));
    });
    await Promise.all(accounts.map(({ id }) => deliverMail(`welcome-mail:${id}`)));
    for (const [account, promotionsEligible] of [
      [blockedAtQueue, false],
      [blockedAtSend, false],
      [alwaysEligible, true],
    ] as const) {
      expect(
        render.mock.calls.find(([, , recipient]) => recipient === account.username)?.[0],
      ).toEqual({ key: 'welcome', data: { promotionsEligible } });
    }
  });

  it('queues one welcome email when the same verification is delivered in parallel', async () => {
    const account = await seedUser(db);
    const [onVerified] = registry.events.getAll().get('identity.email.verified') ?? [];
    if (!onVerified) {
      throw new Error('Email verification handler is missing');
    }
    await Promise.all(
      Array.from({ length: 6 }, () => onVerified.handler({ userId: account.id, playerId: null })),
    );
    const owned = (await mailJobs.getWaiting()).filter(
      (job) => job.data.meta.idempotencyKey === `welcome-mail:${account.id}`,
    );
    expect(owned).toHaveLength(1);
    await deliverMail(`welcome-mail:${account.id}`);
    expect(send.mock.calls.filter(([message]) => message.to === account.email)).toHaveLength(1);
  });
});
