import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const accountClosureRecord = (
  p: DomainEventPayload<'player.account.closed' | 'player.account.reopened'>,
  closed: boolean,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId,
  resourceType: 'player',
  resourceId: p.playerId,
  after: { closed },
});

export const PLAYER_EVENT_RECORDS = {
  'player.account.closed': (p) => accountClosureRecord(p, true),
  'player.account.reopened': (p) => accountClosureRecord(p, false),
  'player.status.changed': (p) => ({
    actorType: p.actorId ? 'admin' : 'system',
    actorId: p.actorId,
    resourceType: 'player',
    resourceId: p.playerId,
    before: { status: p.previousStatus },
    after: { status: p.newStatus },
  }),
  'player.level.changed': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'player',
    resourceId: p.playerId,
    before: { level: p.previousLevel },
    after: { level: p.newLevel },
  }),
  'player.login_blocked': (p) => ({
    resourceType: 'player',
    resourceId: p.playerId,
    result: 'failure',
  }),
} satisfies EventRecordMappers<'player'>;
