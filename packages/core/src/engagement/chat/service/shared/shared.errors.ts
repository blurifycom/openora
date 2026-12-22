import type { Uuid } from '@openora/core/contracts';
import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const ChatRoomNotFoundError = makeNotFoundError('ChatRoom');

export const ChatMessageNotFoundError = makeNotFoundError('ChatMessage');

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

export class ChatPlayerMutedError extends Error {
  readonly data: ChatRestrictionData & { reason: ChatMuteReason; retryAfterMs?: number };

  constructor(
    until: Date | string | null,
    reason: ChatMuteReason = 'muted',
    retryAfterMs?: number,
  ) {
    const untilIso = until instanceof Date ? until.toISOString() : until;
    super(MUTE_MESSAGES[reason](untilIso));
    this.name = 'ChatPlayerMutedError';
    this.data =
      retryAfterMs === undefined
        ? { until: untilIso, reason }
        : { until: untilIso, reason, retryAfterMs };
  }
}

export class ChatPlayerBannedError extends Error {
  readonly data: ChatRestrictionData;

  constructor(until: Date | string | null) {
    super(
      until === null
        ? "You are banned until a chat moderator's decision"
        : `You are banned until ${until instanceof Date ? until.toISOString() : until}`,
    );
    this.name = 'ChatPlayerBannedError';
    this.data = { until: until instanceof Date ? until.toISOString() : until };
  }
}

export const ChatAdminPrivateRoomModerationError = createDomainError(
  'ChatAdminPrivateRoomModerationError',
  () => 'Admin moderation only applies to global or public chat rooms',
);

export const ChatRoomNotMemberError = createDomainError(
  'ChatRoomNotMemberError',
  (roomId: Uuid) => `You are not a member of room: ${roomId}`,
);

export const ChatRoomNotModeratorError = createDomainError(
  'ChatRoomNotModeratorError',
  (roomId: Uuid) => `You are not a moderator of room: ${roomId}`,
);

export const ChatSystemMessageProtectedError = createDomainError(
  'ChatSystemMessageProtectedError',
  () => 'System messages can only be deleted by staff',
);

export const ChatRoomSelfModerationError = createDomainError(
  'ChatRoomSelfModerationError',
  () => 'You cannot kick or ban yourself',
);

export const ChatRoomLastModeratorError = createDomainError(
  'ChatRoomLastModeratorError',
  () => 'Cannot leave: you are the sole moderator of this room',
);

export const ChatRoomOwnerCannotLeaveError = createDomainError(
  'ChatRoomOwnerCannotLeaveError',
  () => 'Cannot leave: transfer ownership or delete the room first',
);

export const ChatRoomJoinCodeNotFoundError = createDomainError(
  'ChatRoomJoinCodeNotFoundError',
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
