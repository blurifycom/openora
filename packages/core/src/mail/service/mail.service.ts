import { createLogger } from '@openora/core/server';
import {
  isPlayRefused,
  type AuditWritePort,
  type EmailTemplateRenderer,
  type EmailSenderPort,
  type JobQueueAdapter,
  type MailTemplate,
  type MailToAddressInput,
  type MailToUserInput,
  type MailRecipientDirectory,
  type PlayEligibilityPort,
} from '@openora/core/contracts';
import { MAIL_SEND_QUEUE, type EncryptedMailSendJob, type MailSendJob } from '../contract/index.js';
import { createMailPayloadCipher, type MailPayloadCipher } from './mail-payload.service.js';

const logger = createLogger('mail');

const DEFAULT_LOCALE = 'en';

const REGULATORY_KEYS = new Set<MailTemplate['key']>([
  'rgLimitUpdated',
  'rgCoolingOffActivated',
  'rgCoolingOffLifted',
  'rgSelfExclusionActivated',
  'rgSelfExclusionLifted',
  'kycResubmissionRequested',
]);

const PLAY_AGAIN_KEYS = new Set<MailTemplate['key']>([
  'rgCoolingOffLifted',
  'rgSelfExclusionLifted',
]);

const MAIL_ENQUEUE_OPTS = {
  attempts: 5,
  backoff: { type: 'exponential', delayMs: 1000 },
} as const;

const ENQUEUE_RETRY_DELAYS_MS = [100, 300, 800];

async function withEnqueueRetry(
  enqueue: () => Promise<unknown>,
  delaysMs: readonly number[] = ENQUEUE_RETRY_DELAYS_MS,
): Promise<void> {
  try {
    await enqueue();
  } catch (err) {
    const [delayMs, ...laterDelaysMs] = delaysMs;
    if (delayMs === undefined) {
      throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await withEnqueueRetry(enqueue, laterDelaysMs);
  }
}

type PlayRead =
  | { kind: 'no_user' }
  | { kind: 'unbound' }
  | { kind: 'failed'; err: unknown }
  | { kind: 'read'; refused: boolean };

function needsPlayGate({ template, recipient }: MailSendJob): boolean {
  return PLAY_AGAIN_KEYS.has(template.key) && recipient.kind === 'user';
}

function isStillRestricted(play: PlayRead): boolean {
  if (play.kind === 'failed') {
    throw play.err;
  }
  return play.kind !== 'read' || play.refused;
}

function withCurrentEligibility(template: MailTemplate, play: PlayRead): MailTemplate {
  if (template.key !== 'welcome' || template.data.promotionsEligible !== true) {
    return template;
  }
  return play.kind === 'read' && !play.refused
    ? template
    : { ...template, data: { promotionsEligible: false } };
}

export type MailServiceDeps = {
  sender: EmailSenderPort;
  renderer: EmailTemplateRenderer;
  directory: MailRecipientDirectory;
  jobQueue: JobQueueAdapter;
  audit: AuditWritePort | null;
  encryptionSecret: string;
  playEligibility?: PlayEligibilityPort | null;
};

type MailServiceContext = {
  sender: EmailSenderPort;
  renderer: EmailTemplateRenderer;
  directory: MailRecipientDirectory;
  jobQueue: JobQueueAdapter;
  audit: AuditWritePort | null;
  playEligibility: PlayEligibilityPort | null;
  payloadCipher: MailPayloadCipher;
};

async function enqueueToUser(
  deps: MailServiceContext,
  { userId, template, idempotencyKey }: MailToUserInput,
): Promise<void> {
  await withEnqueueRetry(() =>
    deps.jobQueue.enqueue(
      MAIL_SEND_QUEUE,
      encrypt(deps, { recipient: { kind: 'user', userId }, template }),
      { idempotencyKey, ...MAIL_ENQUEUE_OPTS },
    ),
  );
}

async function enqueueToAddress(
  deps: MailServiceContext,
  {
    email,
    locale,
    antiPhishingCode,
    recipientName,
    ownerUserId,
    template,
    idempotencyKey,
  }: MailToAddressInput,
): Promise<void> {
  await withEnqueueRetry(() =>
    deps.jobQueue.enqueue(
      MAIL_SEND_QUEUE,
      encrypt(deps, {
        recipient: {
          kind: 'address',
          email,
          ...(locale ? { locale } : {}),
          ...(antiPhishingCode !== undefined ? { antiPhishingCode } : {}),
          ...(recipientName !== undefined ? { recipientName } : {}),
          ...(ownerUserId !== undefined ? { ownerUserId } : {}),
        },
        template,
      }),
      { idempotencyKey, ...MAIL_ENQUEUE_OPTS },
    ),
  );
}

async function deliver(deps: MailServiceContext, job: MailSendJob, attempt = 1): Promise<void> {
  const gate = needsPlayGate(job) ? await readPlay(deps, job) : null;
  if (gate && isStillRestricted(gate)) {
    logger.info({ key: job.template.key }, 'mail skipped: player still restricted from play');
    return;
  }
  const resolved = await resolveRecipient(deps, job);
  if (!resolved) {
    await recordRegulatoryOutcome(deps, 'mail.regulatory_delivery.failed', job, {
      reason: 'no_recipient_email',
      attempt,
    });
    return;
  }
  const play = gate ?? (await readPlay(deps, job));
  const rendered = await deps.renderer.render(
    withCurrentEligibility(job.template, play),
    resolved.locale,
    resolved.name,
    resolved.antiPhishingCode,
    { playRestricted: play.kind === 'read' ? play.refused : play.kind !== 'no_user' },
  );
  await deps.sender.send({
    to: resolved.email,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  });
  await recordRegulatoryOutcome(deps, 'mail.regulatory_delivery.sent', job, {
    locale: resolved.locale,
    attempt,
  });
}

async function readPlay(
  deps: MailServiceContext,
  { template, recipient }: MailSendJob,
): Promise<PlayRead> {
  const userId = recipient.kind === 'user' ? recipient.userId : recipient.ownerUserId;
  if (userId === undefined) {
    return { kind: 'no_user' };
  }
  if (deps.playEligibility === null) {
    logger.warn({ userId, key: template.key }, 'mail play eligibility not bound');
    return { kind: 'unbound' };
  }
  try {
    return { kind: 'read', refused: await isPlayRefused(deps.playEligibility, userId) };
  } catch (err) {
    logger.error({ err, userId, key: template.key }, 'mail play eligibility check failed');
    return { kind: 'failed', err };
  }
}

async function deliverEncrypted(
  deps: MailServiceContext,
  job: EncryptedMailSendJob,
  attempt = 1,
): Promise<void> {
  await deliver(deps, deps.payloadCipher.decrypt(job), attempt);
}

async function onDeliveryExhausted(
  deps: MailServiceContext,
  job: MailSendJob,
  error: Error,
  attempt = 1,
): Promise<void> {
  logger.error(
    { err: error.name, key: job.template.key, recipient: job.recipient.kind },
    'mail delivery exhausted retries',
  );
  const locale = await resolveLocale(deps, job);
  await recordRegulatoryOutcome(deps, 'mail.regulatory_delivery.failed', job, {
    locale,
    reason: error.name,
    attempt,
  });
}

async function onEncryptedDeliveryExhausted(
  deps: MailServiceContext,
  job: EncryptedMailSendJob,
  error: Error,
  attempt = 1,
): Promise<void> {
  const decrypted = decryptDeadLetter(deps, job);
  if (!decrypted) {
    await deps.audit
      ?.record({
        actorType: 'system',
        action: 'mail.regulatory_delivery.failed',
        resourceType: 'email',
        resourceId: null,
        after: { reason: 'payload_undecryptable', queue: MAIL_SEND_QUEUE, attempt },
      })
      .catch((err) => logger.error({ err }, 'mail regulatory audit write failed'));
    return;
  }
  await onDeliveryExhausted(deps, decrypted, error, attempt);
}

function decryptDeadLetter(
  deps: MailServiceContext,
  job: EncryptedMailSendJob,
): MailSendJob | null {
  try {
    return deps.payloadCipher.decrypt(job);
  } catch (decryptErr) {
    logger.error(
      { err: (decryptErr as Error).name, queue: MAIL_SEND_QUEUE },
      'mail dead-letter payload could not be decrypted',
    );
    return null;
  }
}

async function recordRegulatoryOutcome(
  deps: MailServiceContext,
  action: 'mail.regulatory_delivery.sent' | 'mail.regulatory_delivery.failed',
  job: MailSendJob,
  after: { locale?: string; reason?: string; attempt: number },
): Promise<void> {
  if (!deps.audit || !REGULATORY_KEYS.has(job.template.key)) {
    return;
  }
  await deps.audit
    .record({
      actorType: 'system',
      action,
      resourceType: 'email',
      resourceId: job.recipient.kind === 'user' ? job.recipient.userId : null,
      after: { templateKey: job.template.key, ...after },
    })
    .catch((err) => logger.error({ err }, 'mail regulatory audit write failed'));
}

function encrypt(deps: MailServiceContext, job: MailSendJob): EncryptedMailSendJob {
  return deps.payloadCipher.encrypt(job);
}

async function resolveLocale(deps: MailServiceContext, job: MailSendJob): Promise<string> {
  if (job.recipient.kind === 'address') {
    return job.recipient.locale ?? DEFAULT_LOCALE;
  }
  const row = await deps.directory.getMailRecipient(job.recipient.userId);
  return row?.language ?? DEFAULT_LOCALE;
}

async function resolveRecipient(
  deps: MailServiceContext,
  job: MailSendJob,
): Promise<{
  email: string;
  locale: string;
  name: string | null;
  antiPhishingCode: string | null;
} | null> {
  if (job.recipient.kind === 'address') {
    return {
      email: job.recipient.email,
      locale: job.recipient.locale ?? DEFAULT_LOCALE,
      name: job.recipient.recipientName ?? null,
      antiPhishingCode: job.recipient.antiPhishingCode ?? null,
    };
  }
  const row = await deps.directory.getMailRecipient(job.recipient.userId);
  if (!row?.email) {
    logger.warn(
      { userId: job.recipient.userId, key: job.template.key },
      'mail skipped: no email for user',
    );
    return null;
  }
  return {
    email: row.email,
    locale: row.language ?? DEFAULT_LOCALE,
    name: row.name,
    antiPhishingCode: row.antiPhishingCode,
  };
}

export function createMailService(deps: MailServiceDeps) {
  const resolved: MailServiceContext = {
    sender: deps.sender,
    renderer: deps.renderer,
    directory: deps.directory,
    jobQueue: deps.jobQueue,
    audit: deps.audit,
    playEligibility: deps.playEligibility ?? null,
    payloadCipher: createMailPayloadCipher(deps.encryptionSecret),
  };
  return {
    enqueueToUser: (input: MailToUserInput) => enqueueToUser(resolved, input),
    enqueueToAddress: (input: MailToAddressInput) => enqueueToAddress(resolved, input),
    deliver: (job: MailSendJob, attempt?: number) => deliver(resolved, job, attempt),
    deliverEncrypted: (job: EncryptedMailSendJob, attempt?: number) =>
      deliverEncrypted(resolved, job, attempt),
    onDeliveryExhausted: (job: MailSendJob, error: Error, attempt?: number) =>
      onDeliveryExhausted(resolved, job, error, attempt),
    onEncryptedDeliveryExhausted: (job: EncryptedMailSendJob, error: Error, attempt?: number) =>
      onEncryptedDeliveryExhausted(resolved, job, error, attempt),
  };
}

export type MailService = ReturnType<typeof createMailService>;
