import * as z from 'zod';
import {
  PageQuerySchema,
  createKebabSlugSchema,
  QueryBooleanSchema,
  queue,
  MINUTE_MS,
} from '@openora/core/contracts';

export const CatalogQueryBaseSchema = z.object({
  ...PageQuerySchema.shape,
  q: z.string().trim().min(1).max(64).optional(),
});

export const CatalogSlugSchema = createKebabSlugSchema(64);

export const CatalogFilterSchema = CatalogQueryBaseSchema.extend({
  isActive: QueryBooleanSchema.optional(),
});

export const CustomImageUrlSchema = z
  .url({ protocol: /^https$/, normalize: true, abort: true })
  .max(512)
  .refine(
    (v) => {
      const url = new URL(v);
      return url.username === '' && url.password === '';
    },
    { message: 'must not embed credentials' },
  );

export const LEDGER_GAME_RECONCILE_QUEUE = queue('gaming.ledger-game.reconcile');

export const LedgerGameReconcileJobSchema = z.object({});

export const LEDGER_GAME_RECONCILE_INTERVAL_MS = MINUTE_MS;

export const UNANSWERED_LAUNCH_QUEUE = queue('gaming.unanswered-launch.report');

export const UnansweredLaunchJobSchema = z.object({});

export const UNANSWERED_LAUNCH_INTERVAL_MS = MINUTE_MS;

export const LAUNCH_ANSWER_WAIT_MS = 10 * MINUTE_MS;

export const UNANSWERED_LAUNCH_BATCH = 100;

export const SYSTEM_ACTOR_ID = '00000000-0000-0000-0000-000000000000';

export const GAMES_CREATED_EVENT_BATCH = 1000;

export const GAMES_CHANGED_EVENT_BATCH = 1000;
