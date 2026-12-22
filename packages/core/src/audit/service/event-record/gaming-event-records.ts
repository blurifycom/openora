import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const gameRoundRecord = (
  p: DomainEventPayload<'gaming.round.started' | 'gaming.round.ended'>,
): EventRecordOverrides => ({ actorId: p.playerId, actorType: 'player' });

export const GAMING_EVENT_RECORDS = {
  'gaming.provider.created': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_provider',
    resourceId: p.providerId,
    after: {
      slug: p.slug,
      name: p.name,
      aggregatorMappings: p.aggregatorMappings,
      logoUrl: p.logoUrl,
      customLogoUrl: p.customLogoUrl ?? null,
      metadata: p.metadata ?? null,
      isActive: p.isActive,
      autoApproveNewGames: p.autoApproveNewGames,
    },
  }),
  'gaming.provider.updated': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_provider',
    resourceId: p.providerId,
    before: p.before,
    after: p.after,
    correlationId: p.bulkOperationId ?? null,
  }),
  'gaming.tag.created': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_tag',
    resourceId: p.tagId,
    after: {
      name: p.name,
      type: p.type,
      visibility: p.visibility,
      metadata: p.metadata,
    },
  }),
  'gaming.tag.updated': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_tag',
    resourceId: p.tagId,
    before: p.before,
    after: p.after,
  }),
  'gaming.tag.deleted': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_tag',
    resourceId: p.tagId,
    before: p.before,
    after: p.after,
  }),
  'gaming.game.updated': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game',
    resourceId: p.gameId,
    before: p.before,
    after: p.after,
  }),
  'gaming.games.bulk_updated': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game',
    resourceId: null,
    ...(p.operation === 'set_active'
      ? {
          before: {
            isActive: !p.isActive,
            gameIds: p.changedGameIds,
            providerIds: p.changedProviderIds,
          },
          correlationId: p.bulkOperationId,
        }
      : {
          before: {
            addedLinks: p.addedLinks.map(({ gameId }) => ({
              gameId,
              [p.operation === 'add_tags' ? 'tagIds' : 'categoryIds']: [],
            })),
          },
          correlationId: null,
        }),
  }),
  'gaming.games.reviewed': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game',
    resourceId: p.gameIds.length === 1 ? (p.gameIds[0] ?? null) : null,
    before: { reviewStatus: p.previousStatus, gameIds: p.gameIds },
    after: { reviewStatus: p.decision === 'approve' ? 'approved' : 'declined', gameIds: p.gameIds },
    correlationId: p.bulkOperationId ?? null,
  }),
  'gaming.games.auto_approved': (p) => ({
    resourceType: 'game_provider',
    resourceId: p.providerId,
    after: {
      reviewStatus: 'auto_approved',
      gameIds: p.gameIds,
    },
  }),
  'gaming.games.created': (p) => ({
    resourceType: 'game',
    before: null,
    after: { gameIds: p.gameIds },
  }),
  'gaming.games.changed': (p) => ({
    resourceType: 'game',
    before: { tagIds: p.tagIds, providerIds: p.providerIds },
    after: { gameIds: p.gameIds },
  }),
  'gaming.game.availability_changed': (p) => ({
    resourceType: 'game',
    resourceId: p.gameId,
    before: p.before,
    after: p.after,
  }),
  'gaming.round.started': gameRoundRecord,
  'gaming.round.ended': gameRoundRecord,
} satisfies EventRecordMappers<
  'gaming.provider' | 'gaming.tag' | 'gaming.game' | 'gaming.games' | 'gaming.round'
>;
