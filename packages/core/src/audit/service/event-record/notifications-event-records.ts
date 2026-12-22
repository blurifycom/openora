import type { EventRecordMappers } from './event-record.types.js';

export const NOTIFICATIONS_EVENT_RECORDS = {
  'notifications.created': (p) => ({
    resourceType: 'notification',
    resourceId: p.notificationId,
    after: { userId: p.userId },
  }),
} satisfies EventRecordMappers<'notifications'>;
