import type { User, MailTemplate, MailToUserInput } from '@openora/core/contracts';
import { type RgDeps, rgLogger } from '../rg-limit/deps.js';

export async function notifyRgPlayer(
  deps: RgDeps,
  userId: User['id'],
  template: MailTemplate,
  notificationId: MailToUserInput['idempotencyKey'],
) {
  if (!deps.mailDispatch) {
    return;
  }
  try {
    await deps.mailDispatch.toUser({
      userId,
      template,
      idempotencyKey: `rg-notify:${template.key}:${notificationId}`,
    });
  } catch (err) {
    rgLogger.error({ err, userId, key: template.key }, 'RG player mail enqueue failed');
    await deps.audit
      ?.record({
        actorType: 'system',
        action: 'mail.regulatory_delivery.failed',
        resourceType: 'email',
        resourceId: userId,
        after: { templateKey: template.key, reason: 'enqueue_failed' },
      })
      .catch((auditErr) =>
        rgLogger.error({ err: auditErr }, 'RG player mail failure audit write failed'),
      );
  }
}
