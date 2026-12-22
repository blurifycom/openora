import * as z from 'zod';
import { WagerContributionModeSchema, BonusBetClassSchema } from '@openora/core/contracts';

export const StakeWagerInputsSchema = z.object({
  mode: WagerContributionModeSchema,
  rtp: z.string().nullable(),
  categoryPercent: z.string(),
  referenceEdge: z.string().nullable(),
  effectivePercent: z.string(),
  profileVersion: z.number().int().nullable(),
  betClass: BonusBetClassSchema,
});

export type StakeWagerInputs = z.infer<typeof StakeWagerInputsSchema>;
