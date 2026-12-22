import type { Uuid } from '@openora/core/contracts';

export const chatLocks = {
  platformBan: (userId: Uuid) => `chat-platform-ban:${userId}`,
  room: (roomId: Uuid) => `chat-room:${roomId}`,
  account: (userId: Uuid) => `chat-account:${userId}`,
  mute: (userId: Uuid) => `chat-mute:${userId}`,
};
