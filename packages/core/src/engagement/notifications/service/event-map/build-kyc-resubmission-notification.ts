import type { KycTier, Uuid } from '@openora/core/contracts';
import type { CreateNotificationInput } from '../../contract/index.js';
import { notificationInput } from './map-event.js';

export function buildKycResubmissionNotification(payload: {
  userId: CreateNotificationInput['userId'];
  reason: string | null;
  tier: KycTier;
  eventId?: Uuid;
}): CreateNotificationInput {
  return {
    ...notificationInput({
      userId: payload.userId,
      type: 'kyc.resubmission_requested',
      params: {
        reason: payload.tier === 'advanced' ? null : payload.reason || null,
        tier: payload.tier,
      },
    }),
    eventId: payload.eventId ?? null,
  };
}
