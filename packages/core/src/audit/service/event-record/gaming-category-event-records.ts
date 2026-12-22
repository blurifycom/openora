import type { EventRecordMappers } from './event-record.types.js';

const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

export const GAMING_CATEGORY_EVENT_RECORDS = {
  'gaming.category.created': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_category',
    resourceId: p.categoryId,
    after: {
      slug: p.slug,
      name: p.name,
      translations: p.translations ?? {},
      icon: p.icon,
      sortOrder: p.sortOrder,
      isActive: p.isActive,
      sortKey: p.sortKey,
      sortDirection: p.sortDirection ?? null,
      sortParams: p.sortParams,
      rankedAt: p.rankedAt ?? null,
      membershipMode: p.membershipMode,
      membershipRule: p.membershipRule ?? null,
    },
  }),
  'gaming.category.updated': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_category',
    resourceId: p.categoryId,
    before: p.before,
    after: p.after,
  }),
  'gaming.category.games_reordered': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_category',
    resourceId: p.categoryId,
    before: {
      gameIds: p.before,
      sortKey: p.sortKeyBefore,
      sortDirection: p.sortDirectionBefore ?? null,
      sortParams: p.sortParamsBefore,
    },
    after: {
      gameIds: p.after,
      sortKey: p.sortKeyAfter,
      sortDirection: p.sortDirectionAfter ?? null,
      sortParams: p.sortParamsAfter,
    },
  }),
  'gaming.category.pins_updated': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_category',
    resourceId: p.categoryId,
    before: { pins: p.before },
    after: { pins: p.after },
  }),
  'gaming.category.membership_evaluated': (p) => {
    const actorId = p.actorId;
    return {
      actorType: actorId === SYSTEM_ACTOR ? 'system' : 'admin',
      actorId,
      resourceType: 'game_category',
      resourceId: p.categoryId,
      before: { removedGameIds: p.removedGameIds },
      after: {
        trigger: p.trigger,
        matchedCount: p.matchedCount,
        relabeledCount: p.relabeledCount,
        addedGameIds: p.addedGameIds,
      },
    };
  },
  'gaming.category.membership_evaluation.failed': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'game_category',
    resourceId: p.categoryId,
    after: { reason: p.reason },
  }),
} satisfies EventRecordMappers<'gaming.category'>;
