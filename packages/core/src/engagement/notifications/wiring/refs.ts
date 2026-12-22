import type {
  AuditWritePort,
  GeoCheckCommands,
  IdentityReader,
  JobQueueAdapter,
  MailDispatchPort,
  PlayEligibilityPort,
  RealtimeTransport,
} from '@openora/core/contracts';
import { createLogger } from '@openora/core/server';
import type { NotificationsService } from '../service/notifications.service.js';

export type NotificationsRefs = {
  service?: NotificationsService;
  mailDispatch?: MailDispatchPort;
  identityReader?: IdentityReader;
  jobQueue?: JobQueueAdapter;
  realtime?: RealtimeTransport;
  playEligibility?: PlayEligibilityPort;
  geoCheck?: GeoCheckCommands;
  audit?: AuditWritePort;
  retentionDays: number;
};

export const notificationsLogger = createLogger('notifications');

export function requireNotificationsService({ service }: NotificationsRefs): NotificationsService {
  if (!service) {
    throw new Error('notifications service not constructed');
  }
  return service;
}

export function requireNotificationsJobQueue({ jobQueue }: NotificationsRefs): JobQueueAdapter {
  if (!jobQueue) {
    throw new Error('notifications job queue not bound yet');
  }
  return jobQueue;
}
