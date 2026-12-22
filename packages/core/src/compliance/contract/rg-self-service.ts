import * as z from 'zod';
import { RgExclusionSchema } from './rg-exclusion.js';
import { LimitViewSchema } from './rg-limit.js';
import { oc } from '@orpc/contract';
import { UuidSchema } from '@openora/core/contracts';

export const RgSectionSchema = z.object({
  limits: z.array(LimitViewSchema),
  coolingOff: RgExclusionSchema.nullable(),
  selfExclusion: RgExclusionSchema.nullable(),
});

export type RgSection = z.infer<typeof RgSectionSchema>;

export const SELF_SERVICE_BREAK_HOURS = [24, 168, 720] as const;

export const SELF_SERVICE_EXCLUSION_MONTHS = [6, 12, 24, 60] as const;

export const RequestCoolingOffInputSchema = z.object({
  durationHours: z.literal(SELF_SERVICE_BREAK_HOURS),
});

export type RequestCoolingOffInput = z.infer<typeof RequestCoolingOffInputSchema>;

export const RequestSelfExclusionInputSchema = z
  .object({
    isPermanent: z.boolean(),
    durationMonths: z.literal(SELF_SERVICE_EXCLUSION_MONTHS).optional(),
    confirm: z.literal(true),
  })
  .refine((v) => v.isPermanent || v.durationMonths !== undefined, {
    message: 'durationMonths is required unless isPermanent is true',
    path: ['durationMonths'],
  });

export type RequestSelfExclusionInput = z.infer<typeof RequestSelfExclusionInputSchema>;

export const rgSelfServiceContract = {
  getLimits: oc
    .route({ method: 'GET', path: '/compliance/limits' })
    .output(z.array(LimitViewSchema)),

  getRgSection: oc
    .route({ method: 'GET', path: '/compliance/players/{userId}/rg' })
    .input(z.object({ userId: UuidSchema }))
    .output(RgSectionSchema),

  getMyRgSection: oc.route({ method: 'GET', path: '/compliance/rg/me' }).output(RgSectionSchema),

  requestCoolingOff: oc
    .route({ method: 'POST', path: '/compliance/rg/cooling-off' })
    .input(RequestCoolingOffInputSchema)
    .output(RgExclusionSchema),

  requestSelfExclusion: oc
    .route({ method: 'POST', path: '/compliance/rg/self-exclusion' })
    .input(RequestSelfExclusionInputSchema)
    .output(RgExclusionSchema),
};
