import { serializeRow } from '@openora/core/server';
import type { chatRoom } from '../schema/index.js';

export function toRoom(record: typeof chatRoom.$inferSelect) {
  const { deletedAt: _deletedAt, kind: _kind, contextRef: _contextRef, ...room } = record;
  return serializeRow(
    { ...room, isBanned: false, bannedUntil: null },
    { dateFields: ['createdAt', 'bannedUntil', 'scheduledDeletionAt'] },
  );
}
