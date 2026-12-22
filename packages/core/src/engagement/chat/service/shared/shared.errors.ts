import type { Uuid } from '@openora/core/contracts';
import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const ChatRoomNotFoundError = makeNotFoundError('ChatRoom');

export const ChatMessageNotFoundError = makeNotFoundError('ChatMessage', 'NOT_FOUND');

export const ChatContextRoomNotFoundError = makeNotFoundError('ChatContextRoom');

export type ChatRestrictionData = { until: string | null };

export type ChatMuteReason = 'muted' | 'slow_mode' | 'read_only';

const MUTE_MESSAGES: Record<ChatMuteReason, (until: string | null) => string> = {
  muted: (until) =>
    until === null
      ? "You are muted until a chat moderator's decision"
      : `You are muted until ${until}`,
  slow_mode: (until) => `Slow mode: you can post again at ${until}`,
  read_only: () => 'This room is read-only',
};

const isoOf = (until: Date | string | null) =>
  until instanceof Date ? until.toISOString() : until;

export const ChatPlayerMutedError = createDomainError<
  [until: Date | string | null, reason?: ChatMuteReason, retryAfterMs?: number],
  ChatRestrictionData & { reason: ChatMuteReason; retryAfterMs?: number }
>(
  { name: 'ChatPlayerMutedError', code: 'FORBIDDEN' },
  (until, reason = 'muted') => MUTE_MESSAGES[reason](isoOf(until)),
  (until, reason = 'muted', retryAfterMs) =>
    retryAfterMs === undefined
      ? { until: isoOf(until), reason }
      : { until: isoOf(until), reason, retryAfterMs },
);

export const ChatPlayerBannedError = createDomainError<
  [until: Date | string | null],
  ChatRestrictionData
>(
  { name: 'ChatPlayerBannedError', code: 'FORBIDDEN' },
  (until) =>
    until === null
      ? "You are banned until a chat moderator's decision"
      : `You are banned until ${isoOf(until)}`,
  (until) => ({ until: isoOf(until) }),
);

export const ChatAdminPrivateRoomModerationError = createDomainError(
  'ChatAdminPrivateRoomModerationError',
  () => 'Admin moderation only applies to global or public chat rooms',
);

export const ChatRoomNotMemberError = createDomainError(
  'ChatRoomNotMemberError',
  (roomId: Uuid) => `You are not a member of room: ${roomId}`,
);

export const ChatRoomNotModeratorError = createDomainError(
  { name: 'ChatRoomNotModeratorError', code: 'FORBIDDEN' },
  (roomId: Uuid) => `You are not a moderator of room: ${roomId}`,
);

export const ChatSystemMessageProtectedError = createDomainError(
  { name: 'ChatSystemMessageProtectedError', code: 'FORBIDDEN' },
  () => 'System messages can only be deleted by staff',
);

export const ChatRoomSelfModerationError = createDomainError(
  { name: 'ChatRoomSelfModerationError', code: 'BAD_REQUEST' },
  () => 'You cannot kick or ban yourself',
);

export const ChatRoomLastModeratorError = createDomainError(
  { name: 'ChatRoomLastModeratorError', code: 'BAD_REQUEST' },
  () => 'Cannot leave: you are the sole moderator of this room',
);

export const ChatRoomOwnerCannotLeaveError = createDomainError(
  { name: 'ChatRoomOwnerCannotLeaveError', code: 'BAD_REQUEST' },
  () => 'Cannot leave: transfer ownership or delete the room first',
);

export const ChatRoomJoinCodeNotFoundError = createDomainError(
  { name: 'ChatRoomJoinCodeNotFoundError', code: 'NOT_FOUND' },
  (code: string) => `No room found with join code: ${code}`,
);

export const ChatRoomBannedError = createDomainError(
  'ChatRoomBannedError',
  (roomId: Uuid) => `You are banned from room: ${roomId}`,
);

export const ChatRoomLockedError = createDomainError(
  'ChatRoomLockedError',
  (roomId: Uuid) => `Room is locked: ${roomId}`,
  { reason: 'locked' },
);

export const ChatRoomInviteOnlyError = createDomainError(
  'ChatRoomInviteOnlyError',
  (roomId: Uuid) => `Room is invite-only: ${roomId}`,
  { reason: 'invite_only' },
);

export const ChatContextRoomIdConflictError = createDomainError(
  'ChatContextRoomIdConflictError',
  (ref: string, roomId: Uuid, requestedRoomId: Uuid) =>
    `Chat context room ${ref} is room ${roomId}, not ${requestedRoomId}`,
);

export const ChatSystemCardRefusedError = createDomainError(
  'ChatSystemCardRefusedError',
  (messageId: Uuid, outcome: 'conflict' | 'room-gone') =>
    `Chat system message ${messageId} refused: ${outcome}`,
);
