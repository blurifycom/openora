import * as z from 'zod';
import { UuidSchema } from '../common.js';
import { authContextBase } from './shared.js';

export const socialEvents = {
  'social.friend_request.sent': authContextBase.extend({
    friendshipId: UuidSchema,
    requesterId: UuidSchema,
    addresseeId: UuidSchema,
    requesterUsername: z.string(),
  }),
  'social.friend_request.accepted': authContextBase.extend({
    friendshipId: UuidSchema,
    requesterId: UuidSchema,
    addresseeId: UuidSchema,
    accepterId: UuidSchema,
    accepterUsername: z.string(),
  }),
  'social.friendship.removed': authContextBase.extend({
    friendshipId: UuidSchema,
    actorId: UuidSchema,
    actorPlayerId: UuidSchema.nullable(),
    otherUserId: UuidSchema,
    reason: z.enum(['removed_by_player', 'blocked']),
  }),
  'social.friend_request.declined': authContextBase.extend({
    friendshipId: UuidSchema,
    requesterId: UuidSchema,
    addresseeId: UuidSchema,
  }),
  'social.friend_request.cancelled': authContextBase.extend({
    friendshipId: UuidSchema,
    requesterId: UuidSchema,
    addresseeId: UuidSchema,
  }),
} as const;
