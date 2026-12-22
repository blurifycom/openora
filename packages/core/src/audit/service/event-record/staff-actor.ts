import type { Uuid } from '@openora/core/contracts';
import type { EventRecordOverrides } from './event-record.types.js';

const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

export function staffActor(actorId: Uuid): Pick<EventRecordOverrides, 'actorType' | 'actorId'> {
  return { actorType: actorId === SYSTEM_ACTOR ? 'system' : 'admin', actorId };
}
