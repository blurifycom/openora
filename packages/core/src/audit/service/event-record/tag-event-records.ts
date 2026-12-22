import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

const playerTagRecord = (
  p: DomainEventPayload<'tag.player.assigned' | 'tag.player.removed'>,
): EventRecordOverrides => {
  const actorId = p.actorId;
  return {
    actorType: actorId === SYSTEM_ACTOR ? 'system' : 'admin',
    actorId,
    resourceType: 'player',
    resourceId: p.playerId,
    after: { tagKey: p.tagKey, reason: p.reason },
  };
};

const tagDefinitionRecord = (
  p: DomainEventPayload<'tag.created' | 'tag.deleted'>,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId,
  resourceType: 'tag',
  resourceId: p.key,
});

export const TAG_EVENT_RECORDS = {
  'tag.player.assigned': playerTagRecord,
  'tag.player.removed': playerTagRecord,
  'tag.rule.upserted': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'tag-rule',
    resourceId: p.tagKey,
    after: p.after,
  }),
  'tag.created': tagDefinitionRecord,
  'tag.deleted': tagDefinitionRecord,
} satisfies EventRecordMappers<'tag'>;
