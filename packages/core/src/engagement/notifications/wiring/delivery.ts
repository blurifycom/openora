import type { MailTemplate } from '@openora/core/contracts';
import { notificationsChannel, toNotificationDto } from '../router/index.js';
import type { NotificationsService } from '../service/notifications.service.js';
import { notificationsLogger, type NotificationsRefs } from './refs.js';

export async function dispatchMail(
  refs: NotificationsRefs,
  userId: string,
  template: MailTemplate,
  eventId: string,
): Promise<void> {
  if (!refs.mailDispatch) {
    return;
  }
  try {
    await refs.mailDispatch.toUser({
      userId,
      template,
      idempotencyKey: `notifications-mail:${eventId}`,
    });
  } catch (err) {
    notificationsLogger.error({ err, key: template.key }, 'notification mail enqueue failed');
  }
}

export async function dispatchSecurityAlertMail(
  refs: NotificationsRefs,
  userId: string,
  template: MailTemplate,
  eventId: string,
): Promise<void> {
  if (!refs.mailDispatch || !refs.identityReader) {
    return;
  }
  if (!(await refs.identityReader.canReceiveLoginWithdrawalAlerts?.(userId))) {
    return;
  }
  await refs.mailDispatch.toUser({
    userId,
    template,
    idempotencyKey: `security-alert-mail:${eventId}`,
  });
}

export function publishNotification(
  { realtime }: NotificationsRefs,
  record: NonNullable<Awaited<ReturnType<NotificationsService['create']>>>,
) {
  if (!realtime) {
    return;
  }
  const dto = toNotificationDto(record);
  if (dto) {
    void Promise.resolve(realtime.publish(notificationsChannel(record.userId), dto)).catch(
      (err: unknown) => notificationsLogger.error({ err }, 'notification realtime publish failed'),
    );
  }
}
