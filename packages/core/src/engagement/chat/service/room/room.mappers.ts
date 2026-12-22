import { serializeRow } from '@openora/core/server';
import { chatRoomRule, chatRoomConfiguration, type chatRoom } from '../../schema/index.js';

export function toRoom(record: typeof chatRoom.$inferSelect) {
  const { deletedAt: _deletedAt, kind: _kind, contextRef: _contextRef, ...room } = record;
  return serializeRow(
    { ...room, isBanned: false, bannedUntil: null },
    { dateFields: ['createdAt', 'bannedUntil', 'scheduledDeletionAt'] },
  );
}

export function toRule(record: typeof chatRoomRule.$inferSelect) {
  return serializeRow(record, { dateFields: ['createdAt', 'updatedAt'] });
}

export function toConfiguration(record: typeof chatRoomConfiguration.$inferSelect) {
  return serializeRow(record, { dateFields: ['createdAt', 'updatedAt'] });
}
