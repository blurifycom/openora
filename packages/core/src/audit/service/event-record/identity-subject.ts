import type { Uuid } from '@openora/core/contracts';
import type { EventRecordOverrides } from './event-record.types.js';

export function identitySubject(p: {
  playerId?: Uuid | null;
  userId?: Uuid | null;
}): Pick<EventRecordOverrides, 'resourceType' | 'resourceId'> {
  return p.playerId
    ? { resourceType: 'player', resourceId: p.playerId }
    : { resourceType: 'user', resourceId: p.userId ?? null };
}
