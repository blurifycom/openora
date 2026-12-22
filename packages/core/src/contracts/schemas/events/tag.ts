import * as z from 'zod';
import { UuidSchema } from '../common.js';
import { TagKeySchema } from '../tag.js';
import { authContextBase, actorReasonBase } from './shared.js';

const tagPlayerEventBase = actorReasonBase
  .extend({
    playerId: UuidSchema,
    tagKey: TagKeySchema,
    auditRecorded: z.literal(true).optional(),
  })
  .extend(authContextBase.shape);

export const tagEvents = {
  'tag.created': z.object({ key: TagKeySchema, isSticky: z.boolean(), actorId: UuidSchema }),
  'tag.deleted': z.object({ key: TagKeySchema, actorId: UuidSchema }),
  'tag.player.assigned': tagPlayerEventBase,
  'tag.player.removed': tagPlayerEventBase,
  'tag.withdrawal.screened': z.object({
    userId: UuidSchema,
    transactionId: UuidSchema,
    reviewRequired: z.boolean().optional(),
    screenerReviewRequired: z.boolean().optional(),
  }),
  'tag.rule.upserted': authContextBase.extend({
    tagKey: TagKeySchema,
    actorId: UuidSchema,
    after: z.record(z.string(), z.unknown()),
  }),
} as const;
