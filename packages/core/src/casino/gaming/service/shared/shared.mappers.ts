import type { GameProviderAggregatorMapping } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import { gameProvider } from '../../schema/index.js';

export function toProviderSummary(record: typeof gameProvider.$inferSelect) {
  return {
    id: record.id,
    slug: record.slug,
    name: record.name,
    logoUrl: record.logoUrl,
    customLogoUrl: record.customLogoUrl,
  };
}

export function providerSnapshot(
  record: typeof gameProvider.$inferSelect,
  aggregatorMappings: readonly GameProviderAggregatorMapping[],
) {
  return {
    slug: record.slug,
    name: record.name,
    aggregatorMappings: [...aggregatorMappings],
    logoUrl: record.logoUrl,
    customLogoUrl: record.customLogoUrl,
    metadata: record.metadata ?? null,
    isActive: record.isActive,
    autoApproveNewGames: record.autoApproveNewGames,
  };
}

export function toProviderDetail(
  record: typeof gameProvider.$inferSelect,
  aggregatorMappings: readonly GameProviderAggregatorMapping[],
  pendingReviewCount: number,
) {
  const dates = serializeRow(record, { dateFields: ['createdAt', 'updatedAt'] });
  return {
    ...toProviderSummary(record),
    aggregatorMappings: [...aggregatorMappings],
    metadata: record.metadata ?? null,
    isActive: record.isActive,
    autoApproveNewGames: record.autoApproveNewGames,
    pendingReviewCount,
    createdAt: dates.createdAt,
    updatedAt: dates.updatedAt,
  };
}
