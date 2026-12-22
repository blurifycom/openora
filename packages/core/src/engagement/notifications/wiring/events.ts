import type { Cell, DomainEventPayload } from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { buildRgLimitAdminUpdatedNotification } from '../service/event-map/build-rg-limit-admin-updated-notification.js';
import { buildChatRoomScheduledForDeletionNotification } from '../service/event-map/chat-and-social-notification-events.js';
import { notificationEventMap } from '../service/event-map/notification-event-map.js';
import { isStaffKycResubmissionRequest } from '../shared/kyc-resubmission-request.js';
import { publishNotification } from './delivery.js';
import {
  KYC_RESUBMISSION_NOTIFY_QUEUE,
  NOTIFICATIONS_DISPATCH_QUEUE,
  SECURITY_ALERT_DISPATCH_QUEUE,
} from './queues.js';
import {
  notificationsLogger,
  requireNotificationsJobQueue,
  requireNotificationsService,
  type NotificationsRefs,
} from './refs.js';

type Events = Parameters<Plugin<CoreTokenCatalog>['register']>[0]['events'];

const RETRY = { attempts: 5, backoff: { type: 'exponential', delayMs: 1000 } } as const;

const LEGACY_DISPATCH_TEXT = { title: '', body: '' } as const;

export function wireNotificationEvents(events: Events, bindings: Cell<NotificationsRefs>): void {
  subscribeToCreated(events, bindings);
  subscribeToMappedEvents(events, bindings);
  subscribeToWelcomeMail(events, bindings);
  subscribeToSecurityLogin(events, bindings);
  subscribeToLimitChange(events, bindings);
  subscribeToRoomDeletion(events, bindings);
  subscribeToKycResubmission(events, bindings);
}

function subscribeToCreated(events: Events, bindings: Cell<NotificationsRefs>): void {
  events.on('notifications.created', async (payload) => {
    const refs = bindings.get();
    const record = await requireNotificationsService(refs).getById(payload.notificationId);
    if (record) {
      publishNotification(refs, record);
    }
  });
}

function subscribeToMappedEvents(events: Events, bindings: Cell<NotificationsRefs>): void {
  for (const entry of notificationEventMap) {
    events.on(entry.event, async (payload, envelope) => {
      const refs = bindings.get();
      if (!envelope) {
        return;
      }
      await requireNotificationsJobQueue(refs).enqueue(
        NOTIFICATIONS_DISPATCH_QUEUE,
        {
          event: entry.event,
          input: {
            ...entry.buildNotification(payload),
            ...LEGACY_DISPATCH_TEXT,
            eventId: envelope.eventId,
          },
          email: entry.buildEmail(payload, envelope.occurredAt),
          securityAlert: entry.securityAlert,
        },
        {
          idempotencyKey: `notifications-dispatch:${envelope.eventId}`,
          ...RETRY,
        },
      );
    });
  }
}

async function isEligibleForPromotions(
  { playEligibility, geoCheck }: NotificationsRefs,
  userId: string,
  ip: string | null | undefined,
) {
  if (!playEligibility) {
    return false;
  }
  try {
    if (await playEligibility.isRestricted(userId)) {
      return false;
    }
    if (!geoCheck) {
      return true;
    }
    const check = geoCheck.visitorGeoCheck ?? geoCheck.checkAccess;
    return (await check.call(geoCheck, ip ?? null)).allowed;
  } catch (err) {
    notificationsLogger.error({ err, userId }, 'welcome mail promotion eligibility check failed');
    return false;
  }
}

function subscribeToWelcomeMail(events: Events, bindings: Cell<NotificationsRefs>): void {
  events.on('identity.email.verified', async ({ userId, ip }) => {
    const refs = bindings.get();
    requireNotificationsService(refs);
    if (!refs.mailDispatch) {
      return;
    }
    const promotionsEligible = await isEligibleForPromotions(refs, userId, ip);
    await refs.mailDispatch.toUser({
      userId,
      template: { key: 'welcome', data: { promotionsEligible } },
      idempotencyKey: `welcome-mail:${userId}`,
    });
  });
}

function subscribeToSecurityLogin(events: Events, bindings: Cell<NotificationsRefs>): void {
  events.on('identity.authentication.succeeded', async ({ userId }, envelope) => {
    const refs = bindings.get();
    const jobQueue = requireNotificationsJobQueue(refs);
    if (!refs.identityReader) {
      return;
    }
    if (!envelope?.eventId) {
      notificationsLogger.warn(
        { userId },
        'security login alert enqueue skipped: missing event id',
      );
      return;
    }
    if (!(await refs.identityReader.canReceiveLoginWithdrawalAlerts?.(userId))) {
      return;
    }
    await jobQueue.enqueue(
      SECURITY_ALERT_DISPATCH_QUEUE,
      { userId, eventId: envelope.eventId, occurredAt: envelope.occurredAt },
      {
        idempotencyKey: `security-login-alert:${envelope.eventId}`,
        ...RETRY,
      },
    );
  });
}

function subscribeToLimitChange(events: Events, bindings: Cell<NotificationsRefs>): void {
  events.on('rg.limit.set', async (payload, envelope) => {
    const refs = bindings.get();
    if (payload.reason === null) {
      return;
    }
    await requireNotificationsService(refs).create({
      ...buildRgLimitAdminUpdatedNotification(payload),
      ...(envelope ? { eventId: envelope.eventId } : {}),
    });
  });
}

async function enqueueRoomDeletionNotices(
  refs: NotificationsRefs,
  {
    roomId,
    roomName,
    memberIds,
    previousOwnerId,
  }: DomainEventPayload<'chat.room.scheduled_for_deletion'>,
  eventId: string,
): Promise<void> {
  const jobQueue = requireNotificationsJobQueue(refs);
  for (const userId of memberIds.filter((id) => id !== previousOwnerId)) {
    await jobQueue.enqueue(
      NOTIFICATIONS_DISPATCH_QUEUE,
      {
        event: 'chat.room.scheduled_for_deletion',
        input: {
          ...LEGACY_DISPATCH_TEXT,
          ...buildChatRoomScheduledForDeletionNotification({ userId, roomId, roomName }),
        },
      },
      {
        idempotencyKey: `notifications-dispatch:${eventId}:${userId}`,
        ...RETRY,
      },
    );
  }
}

function subscribeToRoomDeletion(events: Events, bindings: Cell<NotificationsRefs>): void {
  events.on('chat.room.scheduled_for_deletion', async (payload, envelope) => {
    const refs = bindings.get();
    if (!envelope?.eventId) {
      notificationsLogger.warn(
        { roomId: payload.roomId },
        'chat-room-deletion notify skipped: missing eventId',
      );
      return;
    }
    await enqueueRoomDeletionNotices(refs, payload, envelope.eventId);
  });
}

function subscribeToKycResubmission(events: Events, bindings: Cell<NotificationsRefs>): void {
  events.on('compliance.kyc.updated', async (payload, envelope) => {
    const refs = bindings.get();
    if (!isStaffKycResubmissionRequest(payload)) {
      return;
    }
    if (!envelope?.eventId) {
      notificationsLogger.warn(
        { userId: payload.userId },
        'kyc-resubmission-notify enqueue skipped: missing eventId',
      );
      return;
    }
    await requireNotificationsJobQueue(refs).enqueue(
      KYC_RESUBMISSION_NOTIFY_QUEUE,
      {
        userId: payload.userId,
        reason: payload.tier === 'advanced' ? null : payload.reason,
        tier: payload.tier,
        eventId: envelope.eventId,
      },
      {
        idempotencyKey: `kyc-resubmission-notify:${envelope.eventId}`,
        ...RETRY,
      },
    );
  });
}
