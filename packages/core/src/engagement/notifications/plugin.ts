import { AUDIT_WRITER, GEO_CHECK_COMMANDS } from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { wireNotificationEvents } from './wiring/events.js';
import { wireNotificationJobs } from './wiring/jobs.js';
import { createNotificationsRefs, mountNotificationsRouter } from './wiring/router.js';

export { buildKycResubmissionNotification } from './service/event-map/build-kyc-resubmission-notification.js';
export { buildRgLimitAdminUpdatedNotification } from './service/event-map/build-rg-limit-admin-updated-notification.js';
export { buildChatRoomScheduledForDeletionNotification } from './service/event-map/chat-and-social-notification-events.js';
export { compactData } from './service/event-map/map-event.js';
export { notificationEventMap } from './service/event-map/notification-event-map.js';

export default {
  id: 'notifications',
  controlPorts: [
    {
      port: AUDIT_WRITER,
      without: 'a KYC resubmission notice that never reaches the mail queue goes unaudited',
      boundBy: 'audit',
    },
    {
      port: GEO_CHECK_COMMANDS,
      without: 'welcome mails offer promotions without the country check',
      boundBy: 'compliance',
    },
  ],
  register(ctx) {
    const refs = createNotificationsRefs();
    wireNotificationEvents(ctx.events, refs);
    wireNotificationJobs(ctx.jobs, refs);
    ctx.routers.add('notifications', (c, options) =>
      mountNotificationsRouter(c, refs, options?.mounted !== false),
    );
  },
} as const satisfies Plugin<CoreTokenCatalog>;
