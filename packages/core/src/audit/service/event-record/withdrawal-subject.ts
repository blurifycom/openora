import type { Uuid } from '@openora/core/contracts';
import type { EventRecordOverrides } from './event-record.types.js';

export function withdrawalSubject(p: {
  playerId?: Uuid | null;
  transactionId: Uuid;
}): Pick<EventRecordOverrides, 'resourceType' | 'resourceId'> {
  return p.playerId
    ? { resourceType: 'player', resourceId: p.playerId }
    : { resourceType: 'withdrawal', resourceId: p.transactionId };
}
