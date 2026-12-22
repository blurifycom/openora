import type { EventRecordMappers } from './event-record.types.js';

export const SOCIAL_EVENT_RECORDS = {
  'social.friend_request.sent': (p) => ({
    actorType: 'player',
    actorId: p.requesterId,
    resourceType: 'friendship',
    resourceId: p.friendshipId,
    after: { addresseeId: p.addresseeId, status: 'pending' },
  }),
  'social.friend_request.accepted': (p) => ({
    actorType: 'player',
    actorId: p.accepterId,
    resourceType: 'friendship',
    resourceId: p.friendshipId,
    after: { status: 'accepted' },
  }),
  'social.friendship.removed': (p) => {
    const actorPlayerId = p.actorPlayerId;
    return {
      actorType: actorPlayerId ? 'player' : 'admin',
      actorId: actorPlayerId ? actorPlayerId : p.actorId,
      resourceType: 'friendship',
      resourceId: p.friendshipId,
      after: { status: 'removed', reason: p.reason },
    };
  },
  'social.friend_request.declined': (p) => ({
    actorType: 'player',
    actorId: p.addresseeId,
    resourceType: 'friendship',
    resourceId: p.friendshipId,
    after: { status: 'declined' },
  }),
  'social.friend_request.cancelled': (p) => ({
    actorType: 'player',
    actorId: p.requesterId,
    resourceType: 'friendship',
    resourceId: p.friendshipId,
    after: { status: 'cancelled' },
  }),
} satisfies EventRecordMappers<'social'>;
