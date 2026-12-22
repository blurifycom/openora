import type { DomainEventPayload } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';

const playerRestrictionRecord = (
  p: DomainEventPayload<
    'chat.user.blocked' | 'chat.user.unblocked' | 'chat.user.ignored' | 'chat.user.unignored'
  >,
): EventRecordOverrides => ({
  actorType: 'player',
  actorId: p.actorPlayerId,
  resourceType: 'player',
  resourceId: p.playerId,
});

const privateRoomRecord = (
  p: DomainEventPayload<'chat.private_room.created' | 'chat.private_room.deleted'>,
): EventRecordOverrides => ({
  actorType: 'player',
  actorId: p.playerId,
  resourceType: 'chat_room',
  resourceId: p.roomId,
});

const chatRoomRecord = (
  p: DomainEventPayload<'chat.room.created' | 'chat.room.updated' | 'chat.room.deleted'>,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId ?? null,
  resourceType: 'chat_room',
  resourceId: p.roomId,
});

const roomMembershipRecord = (
  p: DomainEventPayload<'chat.room.member.joined' | 'chat.room.member.left'>,
): EventRecordOverrides => {
  const adminId = 'adminId' in p ? (p.adminId ?? null) : null;
  return {
    actorType: adminId ? 'admin' : 'player',
    actorId: adminId ?? p.playerId,
    resourceType: 'chat_room_member',
    resourceId: p.userId,
    after: { roomId: p.roomId },
  };
};

const sentInviteRecord = (
  p: DomainEventPayload<'chat.room.invite.sent' | 'chat.room.invite.withheld'>,
  withheld: { withheld?: true },
): EventRecordOverrides => ({
  actorType: 'player',
  actorId: p.playerId ?? p.inviterId,
  resourceType: 'chat_room_invite',
  resourceId: p.inviteId,
  after: { roomId: p.roomId, inviteeId: p.inviteeId, status: 'pending', ...withheld },
});

const answeredInviteRecord = (
  p: DomainEventPayload<'chat.room.invite.accepted' | 'chat.room.invite.declined'>,
  status: 'accepted' | 'declined',
): EventRecordOverrides => ({
  actorType: 'player',
  actorId: p.playerId ?? p.inviteeId,
  resourceType: 'chat_room_invite',
  resourceId: p.inviteId,
  result: 'success',
  after: { roomId: p.roomId, inviterId: p.inviterId, status },
});

export const CHAT_EVENT_RECORDS = {
  'chat.user.blocked': playerRestrictionRecord,
  'chat.user.unblocked': playerRestrictionRecord,
  'chat.user.ignored': playerRestrictionRecord,
  'chat.user.unignored': playerRestrictionRecord,
  'chat.room.member.kicked': (p) => ({
    actorType: 'player',
    actorId: p.playerId,
    resourceType: 'chat_room_member',
    resourceId: p.userId,
    after: { roomId: p.roomId },
  }),
  'chat.room.member.banned': (p) => ({
    actorType: 'player',
    actorId: p.playerId ?? p.bannedBy,
    resourceType: 'chat_room_member',
    resourceId: p.userId,
    before: p.replaced ?? null,
    after: { roomId: p.roomId, reason: p.reason ?? null, expiresAt: p.expiresAt ?? null },
  }),
  'chat.private_room.created': privateRoomRecord,
  'chat.private_room.deleted': (p) => ({
    ...privateRoomRecord(p),
    before: p.before,
    after: p.after,
  }),
  'chat.room.created': (p) => ({
    ...chatRoomRecord(p),
    after: { name: p.name, slug: p.slug, category: p.category },
  }),
  'chat.room.updated': (p) => ({ ...chatRoomRecord(p), before: p.before, after: p.after }),
  'chat.room.deleted': (p) => ({ ...chatRoomRecord(p), before: p.before }),
  'chat.room.member.joined': roomMembershipRecord,
  'chat.room.member.left': roomMembershipRecord,
  'chat.room.invite.sent': (p) => sentInviteRecord(p, {}),
  'chat.room.invite.withheld': (p) => sentInviteRecord(p, { withheld: true }),
  'chat.room.invite.accepted': (p) => answeredInviteRecord(p, 'accepted'),
  'chat.room.invite.declined': (p) => answeredInviteRecord(p, 'declined'),
  'chat.room.invite.expired': (p) => {
    const actorId = p.actorId ?? null;
    const actorPlayerId = p.actorPlayerId ?? null;
    return {
      actorType: actorId ? (actorPlayerId ? 'player' : 'admin') : 'system',
      actorId: actorId ? (actorPlayerId ?? actorId) : null,
      resourceType: 'chat_room_invite',
      resourceId: p.inviteId,
      after: {
        roomId: p.roomId,
        inviterId: p.inviterId,
        inviteeId: p.inviteeId,
        status: 'expired',
      },
    };
  },
  'chat.room.member.role-changed': (p) => ({
    actorType: p.playerId ? 'player' : 'admin',
    actorId: p.playerId ?? p.changedBy,
    resourceType: 'chat_room_member',
    resourceId: p.userId,
    before: { roomId: p.roomId, role: p.previousRole },
    after: { roomId: p.roomId, role: p.role },
  }),
  'chat.room.deletion.cancelled': (p) => ({
    resourceType: 'chat_room',
    resourceId: p.roomId,
    after: {
      ownerId: p.ownerId,
      scheduledDeletionAt: null,
      memberCount: p.memberIds.length,
    },
  }),
  'chat.room.ownership.transferred': (p) => ({
    resourceType: 'chat_room',
    resourceId: p.roomId,
    after: { previousOwnerId: p.previousOwnerId, newOwnerId: p.newOwnerId, reason: p.reason },
  }),
  'chat.room.scheduled_for_deletion': (p) => ({
    resourceType: 'chat_room',
    resourceId: p.roomId,
    after: {
      previousOwnerId: p.previousOwnerId,
      scheduledDeletionAt: p.scheduledDeletionAt,
      memberCount: p.memberIds.length,
    },
  }),
} satisfies EventRecordMappers<'chat'>;
