import type { DomainEventPayload } from '@openora/core/contracts';
import type { CreateNotificationInput } from '../../contract/index.js';
import { notificationInput } from './map-event.js';

export function buildRgLimitAdminUpdatedNotification(
  p: DomainEventPayload<'rg.limit.set'>,
): CreateNotificationInput {
  return notificationInput({
    userId: p.userId,
    type: 'rg.limit.admin_updated',
    params: {
      period: p.period,
      limitType: p.type,
      previousAmount: p.previousAmount,
      previousMinutes: p.previousMinutes === null ? null : String(p.previousMinutes),
      amount: p.amount,
      minutes: p.minutes === null ? null : String(p.minutes),
      currency: p.currency,
      previousCurrency: p.previousCurrency,
    },
  });
}
