import * as z from 'zod';
import { MailTemplateSchema, TimestampSchema, UuidSchema } from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { QueuedNotificationInputSchema } from '../contract/index.js';
import { buildKycResubmissionNotification } from '../service/event-map/build-kyc-resubmission-notification.js';
import { KycResubmissionNotifyJobSchema } from '../shared/kyc-resubmission-request.js';
import { dispatchMail, dispatchSecurityAlertMail } from './delivery.js';
import {
  KYC_RESUBMISSION_NOTIFY_QUEUE,
  NOTIFICATIONS_DISPATCH_QUEUE,
  NOTIFICATIONS_RETENTION_PURGE_QUEUE,
  SECURITY_ALERT_DISPATCH_QUEUE,
} from './queues.js';
import { notificationsLogger, type NotificationsRefs } from './refs.js';

type Jobs = Parameters<Plugin<CoreTokenCatalog>['register']>[0]['jobs'];

const NotificationDispatchJobSchema = z.object({
  event: z.string(),
  input: QueuedNotificationInputSchema,
  email: MailTemplateSchema.nullish(),
  securityAlert: z.boolean().default(false),
});

const SecurityAlertDispatchJobSchema = z.object({
  userId: UuidSchema,
  eventId: UuidSchema,
  occurredAt: TimestampSchema,
});

export function wireNotificationJobs(jobs: Jobs, refs: NotificationsRefs): void {
  workKycResubmissionNotices(jobs, refs);
  workNotificationDispatch(jobs, refs);
  workSecurityAlerts(jobs, refs);
  workRetentionPurge(jobs, refs);
}

function workKycResubmissionNotices(jobs: Jobs, refs: NotificationsRefs): void {
  jobs.worker({
    queue: KYC_RESUBMISSION_NOTIFY_QUEUE,
    schema: KycResubmissionNotifyJobSchema,
    handler: async ({ payload }) => {
      if (!refs.service) {
        return;
      }
      await refs.service.create(buildKycResubmissionNotification(payload));
      if (!payload.eventId || !refs.mailDispatch) {
        return;
      }
      await refs.mailDispatch.toUser({
        userId: payload.userId,
        template: {
          key: 'kycResubmissionRequested',
          data: {
            reason: payload.tier === 'advanced' ? null : payload.reason,
            tier: payload.tier,
          },
        },
        idempotencyKey: `notifications-mail:${payload.eventId}`,
      });
    },
    onDeadLetter: async (jobCtx, error) => {
      notificationsLogger.error(
        { err: error, userId: jobCtx.payload.userId, jobId: jobCtx.id },
        'kyc resubmission notice exhausted retries',
      );
      await refs.audit
        ?.record({
          actorType: 'system',
          action: 'mail.regulatory_delivery.failed',
          resourceType: 'email',
          resourceId: jobCtx.payload.userId,
          after: {
            templateKey: 'kycResubmissionRequested',
            reason: 'enqueue_exhausted',
            attempt: jobCtx.attempt,
          },
        })
        .catch((err: unknown) =>
          notificationsLogger.error({ err }, 'kyc resubmission notice audit write failed'),
        );
    },
  });
}

function workNotificationDispatch(jobs: Jobs, refs: NotificationsRefs): void {
  jobs.worker({
    queue: NOTIFICATIONS_DISPATCH_QUEUE,
    schema: NotificationDispatchJobSchema,
    handler: async ({ payload }) => {
      if (!refs.service) {
        return;
      }
      const record = await refs.service.createFromQueuedJob(payload.input);
      if (!record) {
        if (payload.securityAlert && payload.email && payload.input.eventId) {
          await dispatchSecurityAlertMail(
            refs,
            payload.input.userId,
            payload.email,
            payload.input.eventId,
          );
        }
        return;
      }
      if (payload.email) {
        const mailKey = payload.input.eventId ?? record.id;
        await (payload.securityAlert
          ? dispatchSecurityAlertMail(refs, record.userId, payload.email, mailKey)
          : dispatchMail(refs, record.userId, payload.email, mailKey));
      }
    },
    onDeadLetter: (jobCtx, error) => {
      notificationsLogger.error(
        { err: error, event: jobCtx.payload.event, jobId: jobCtx.id },
        'notification dispatch exhausted retries',
      );
    },
  });
}

function workSecurityAlerts(jobs: Jobs, refs: NotificationsRefs): void {
  jobs.worker({
    queue: SECURITY_ALERT_DISPATCH_QUEUE,
    schema: SecurityAlertDispatchJobSchema,
    handler: async ({ payload }) => {
      await dispatchSecurityAlertMail(
        refs,
        payload.userId,
        { key: 'securityLoginAlert', data: { occurredAt: payload.occurredAt } },
        payload.eventId,
      );
    },
    onDeadLetter: (jobCtx, error) => {
      notificationsLogger.error(
        { err: error, userId: jobCtx.payload.userId, jobId: jobCtx.id },
        'security login alert delivery exhausted retries',
      );
    },
  });
}

function workRetentionPurge(jobs: Jobs, refs: NotificationsRefs): void {
  jobs.worker({
    queue: NOTIFICATIONS_RETENTION_PURGE_QUEUE,
    schema: z.object({}),
    handler: async () => {
      if (!refs.service) {
        return;
      }
      const { count } = await refs.service.purgeExpired(refs.retentionDays);
      notificationsLogger.info({ count }, 'notification retention purge complete');
    },
  });
}
