import type { DomainEventPayload } from '@openora/core/contracts';
import type { CreateNotificationInput } from '../../contract/index.js';
import {
  compactData,
  mapEvent,
  notificationInput,
  type NotificationMapEntry,
} from './map-event.js';

export const chatAndSocialNotificationEvents: NotificationMapEntry[] = [
  mapEvent('chat.user.mentioned', (p) =>
    notificationInput({
      userId: p.mentionedUserId,
      type: 'chat.mention',
      params: { byUsername: p.byUsername },
      data: compactData({ roomId: p.roomId, messageId: p.messageId }),
    }),
  ),

  mapEvent('chat.room.invite.sent', (p) =>
    notificationInput({
      userId: p.inviteeId,
      type: 'chat.room_invite.received',
      params: { inviterUsername: p.inviterUsername, roomName: p.roomName },
      data: {
        inviteId: p.inviteId,
        roomId: p.roomId,
        inviterId: p.inviterId,
        roomName: p.roomName,
      },
    }),
  ),

  mapEvent('social.friend_request.sent', (p) =>
    notificationInput({
      userId: p.addresseeId,
      type: 'social.friend_request.received',
      params: { requesterUsername: p.requesterUsername },
      data: { requesterId: p.requesterId },
    }),
  ),

  mapEvent('social.friend_request.accepted', (p) =>
    notificationInput({
      userId: p.requesterId,
      type: 'social.friend_request.accepted',
      params: { accepterUsername: p.accepterUsername },
      data: { accepterId: p.accepterId },
    }),
  ),

  mapEvent('chat.room.ownership.transferred', (p) =>
    notificationInput({
      userId: p.newOwnerId,
      type: 'chat.room.ownership_transferred',
      params: { roomName: p.roomName },
      data: { roomId: p.roomId },
    }),
  ),
];

export function buildChatRoomScheduledForDeletionNotification(payload: {
  userId: CreateNotificationInput['userId'];
  roomId: DomainEventPayload<'chat.room.scheduled_for_deletion'>['roomId'];
  roomName: string;
}): CreateNotificationInput {
  return notificationInput({
    userId: payload.userId,
    type: 'chat.room.scheduled_for_deletion',
    params: { roomName: payload.roomName },
    data: { roomId: payload.roomId },
  });
}
