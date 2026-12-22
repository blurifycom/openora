import * as z from 'zod';
import { ClientMetaSchema, UuidSchema } from '../common.js';
import { GameBulkIdsSchema } from '../game.js';

export const authContextBase = ClientMetaSchema.partial();

export const PROJECTION_REPAIR_REQUEST_MAX_USERS = 500;

export const projectionRepairRequest = z.object({
  userIds: z.array(UuidSchema).min(1).max(PROJECTION_REPAIR_REQUEST_MAX_USERS),
});

export const actorReasonBase = z.object({ actorId: UuidSchema, reason: z.string() });

export const gameBulkEventBase = z
  .object({ actorId: UuidSchema, target: GameBulkIdsSchema, notFound: GameBulkIdsSchema })
  .extend(authContextBase.shape);
