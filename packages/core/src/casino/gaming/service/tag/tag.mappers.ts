import { GameTagSnapshotSchema } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import { toGameTagSummary } from '../../../shared/game-catalog.js';
import { gameTag } from '../../schema/index.js';

export function toGameTagEventSnapshot(record: typeof gameTag.$inferSelect) {
  return GameTagSnapshotSchema.parse(toGameTagSummary(record));
}

export function toGameTagDetail(record: typeof gameTag.$inferSelect) {
  const dates = serializeRow(record, { dateFields: ['createdAt', 'updatedAt'] });

  return {
    ...toGameTagSummary(record),
    createdAt: dates.createdAt,
    updatedAt: dates.updatedAt,
  };
}
