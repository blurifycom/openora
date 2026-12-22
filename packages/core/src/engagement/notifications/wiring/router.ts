import {
  AUDIT_WRITER,
  GEO_CHECK_COMMANDS,
  IDENTITY_READER,
  JOB_QUEUE,
  LEDGER_PLAY_ELIGIBILITY,
  MAIL_DISPATCH,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY,
  REALTIME_TRANSPORT,
} from '@openora/core/contracts';
import {
  DRIZZLE,
  EVENT_BUS,
  optionalPort,
  type CoreTokenCatalog,
  type TypedContainer,
} from '@openora/core/server';
import { createNotificationsRouter } from '../router/index.js';
import { NotificationsService } from '../service/notifications.service.js';
import { NOTIFICATIONS_RETENTION_PURGE_QUEUE } from './queues.js';
import { notificationsLogger, type NotificationsRefs } from './refs.js';

const DEFAULT_NOTIFICATIONS_RETENTION_DAYS = 30;
const DEFAULT_NOTIFICATIONS_RETENTION_CRON = '0 3 * * *';

export function createNotificationsRefs(): NotificationsRefs {
  return { retentionDays: DEFAULT_NOTIFICATIONS_RETENTION_DAYS };
}

export function mountNotificationsRouter(
  c: TypedContainer<CoreTokenCatalog>,
  refs: NotificationsRefs,
  mounted: boolean,
) {
  const service = new NotificationsService(c.get(DRIZZLE), c.get(EVENT_BUS));
  const jobQueue = c.get(JOB_QUEUE);
  const realtime = c.get(REALTIME_TRANSPORT);
  const retention = optionalPort(c, PLATFORM_CONFIG)?.notifications?.retention;
  Object.assign(refs, {
    service,
    mailDispatch: optionalPort(c, MAIL_DISPATCH),
    identityReader: c.get(IDENTITY_READER),
    jobQueue,
    realtime,
    playEligibility: optionalPort(c, LEDGER_PLAY_ELIGIBILITY) ?? optionalPort(c, PLAY_ELIGIBILITY),
    geoCheck: optionalPort(c, GEO_CHECK_COMMANDS),
    audit: optionalPort(c, AUDIT_WRITER),
    retentionDays: retention?.days ?? DEFAULT_NOTIFICATIONS_RETENTION_DAYS,
  } satisfies NotificationsRefs);
  if (mounted) {
    void jobQueue
      .schedule(
        NOTIFICATIONS_RETENTION_PURGE_QUEUE,
        'notifications.retention-purge.daily',
        {},
        { cron: retention?.cron ?? DEFAULT_NOTIFICATIONS_RETENTION_CRON },
      )
      .catch((err: unknown) =>
        notificationsLogger.error({ err }, 'notifications retention-purge schedule failed'),
      );
  }
  return createNotificationsRouter({ notifications: service, realtime });
}
