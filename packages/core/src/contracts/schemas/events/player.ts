import * as z from 'zod';
import { UuidSchema } from '../common.js';
import { PlayerStatusSchema } from '../player.js';
import { authContextBase } from './shared.js';

export const playerEvents = {
  'player.level.changed': z.object({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    previousLevel: z.number().int(),
    newLevel: z.number().int(),
    actorId: UuidSchema,
  }),
  'player.login_blocked': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    status: PlayerStatusSchema,
  }),
  'player.account.closed': authContextBase.extend({
    playerId: UuidSchema,
    userId: UuidSchema,
    actorId: UuidSchema,
  }),
  'player.account.reopened': authContextBase.extend({
    playerId: UuidSchema,
    userId: UuidSchema,
    actorId: UuidSchema,
  }),
  'player.status.changed': authContextBase.extend({
    playerId: UuidSchema,
    userId: UuidSchema,
    actorId: UuidSchema.nullable(),
    previousStatus: PlayerStatusSchema,
    newStatus: PlayerStatusSchema,
  }),
  'player.account_manager.changed': authContextBase.extend({
    playerId: UuidSchema,
    userId: UuidSchema,
    previousAccountManagerId: UuidSchema.nullable(),
    accountManagerId: UuidSchema.nullable(),
    actorId: UuidSchema,
  }),
} as const;
