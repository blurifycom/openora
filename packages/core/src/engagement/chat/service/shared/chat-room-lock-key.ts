import type { Uuid } from '@openora/core/contracts';

export function chatPlatformBanLockKey(userId: Uuid) {
  return `chat-platform-ban:${userId}`;
}

export function chatRoomLockKey(roomId: Uuid) {
  return `chat-room:${roomId}`;
}

export function chatAccountLockKey(userId: Uuid) {
  return `chat-account:${userId}`;
}

export function chatMuteLockKey(userId: Uuid) {
  return `chat-mute:${userId}`;
}
