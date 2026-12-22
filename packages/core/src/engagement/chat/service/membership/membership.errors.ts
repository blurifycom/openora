import type { Uuid } from '@openora/core/contracts';
import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const ChatRoomInviteNotFoundError = makeNotFoundError('ChatRoomInvite', 'NOT_FOUND');

export const ChatRoomInviteForbiddenError = createDomainError(
  { name: 'ChatRoomInviteForbiddenError', code: 'FORBIDDEN' },
  (roomId: Uuid) => `You cannot invite players to room: ${roomId}`,
  { reason: 'forbidden' },
);

export const ChatRoomInviteSelfError = createDomainError(
  { name: 'ChatRoomInviteSelfError', code: 'BAD_REQUEST' },
  () => 'You cannot invite yourself',
  { reason: 'self' },
);

export const ChatRoomInviteeNotPlayerError = createDomainError(
  { name: 'ChatRoomInviteeNotPlayerError', code: 'BAD_REQUEST' },
  (userId: Uuid) => `Only players can be invited: ${userId}`,
  { reason: 'not_player' },
);

export const ChatRoomInviteeBannedError = createDomainError(
  { name: 'ChatRoomInviteeBannedError', code: 'FORBIDDEN' },
  (userId: Uuid) => `This player is banned from the room: ${userId}`,
  { reason: 'banned' },
);

export const ChatRoomInviteeAlreadyMemberError = createDomainError(
  { name: 'ChatRoomInviteeAlreadyMemberError', code: 'CONFLICT' },
  (userId: Uuid) => `This player is already a member: ${userId}`,
  { reason: 'member' },
);

export const ChatRoomInvitePendingError = createDomainError(
  { name: 'ChatRoomInvitePendingError', code: 'CONFLICT' },
  (userId: Uuid) => `This player already has a pending invite: ${userId}`,
  { reason: 'invited' },
);

export const ChatRoomInviterBlockedError = createDomainError(
  { name: 'ChatRoomInviterBlockedError', code: 'FORBIDDEN' },
  () => 'You have blocked the player who sent this invite',
  { reason: 'blocked' },
);
