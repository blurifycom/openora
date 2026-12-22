import type { EventRecordMappers } from './event-record.types.js';

export const LOBBY_EVENT_RECORDS = {
  'lobby.layout.updated': (p) => ({
    actorType: p.actorId ? 'admin' : 'system',
    actorId: p.actorId ?? null,
    resourceType: 'lobby-layout',
    resourceId: p.layoutKey,
    before: p.before,
    after: p.after,
  }),
} satisfies EventRecordMappers<'lobby'>;
