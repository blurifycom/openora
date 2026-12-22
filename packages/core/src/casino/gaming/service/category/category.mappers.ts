import { serializeRow } from '@openora/core/server';
import { toCategorySummary } from '../../../shared/game-catalog.js';
import { gameCategory } from '../../schema/index.js';

export function categorySnapshot(record: typeof gameCategory.$inferSelect) {
  return {
    slug: record.slug,
    name: record.name,
    translations: record.translations ?? {},
    icon: record.icon,
    sortOrder: record.sortOrder,
    isActive: record.isActive,
    sortKey: record.sortKey,
    sortDirection: record.sortDirection,
    sortParams: record.sortParams ?? {},
    rankedAt: record.rankedAt ? record.rankedAt.toISOString() : null,
    membershipMode: record.membershipMode,
    membershipRule: record.membershipRule ?? null,
  };
}

export function toCategoryDetail(record: typeof gameCategory.$inferSelect) {
  const dates = serializeRow(record, { dateFields: ['createdAt', 'updatedAt'] });
  return {
    ...toCategorySummary(record),
    isActive: record.isActive,
    sortKey: record.sortKey,
    sortDirection: record.sortDirection,
    sortParams: record.sortParams ?? {},
    rankedAt: record.rankedAt ? record.rankedAt.toISOString() : null,
    membershipMode: record.membershipMode,
    membershipRule: record.membershipRule ?? null,
    membershipEvaluatedAt: record.membershipEvaluatedAt
      ? record.membershipEvaluatedAt.toISOString()
      : null,
    membershipAttemptedAt: record.membershipAttemptedAt
      ? record.membershipAttemptedAt.toISOString()
      : null,
    membershipLastError: record.membershipLastError,
    createdAt: dates.createdAt,
    updatedAt: dates.updatedAt,
  };
}
