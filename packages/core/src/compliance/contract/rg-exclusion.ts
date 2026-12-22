import * as z from 'zod';
import {
  UuidSchema,
  ExclusionKindSchema,
  ExclusionStatusSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const RgExclusionSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  kind: ExclusionKindSchema,
  status: ExclusionStatusSchema,
  reason: z.string(),
  isPermanent: z.boolean(),
  startsAt: TimestampSchema,
  expiresAt: TimestampSchema.nullable(),
  liftedAt: TimestampSchema.nullable(),
  reactivatableAt: TimestampSchema.nullable().optional(),
  liftedReason: z.string().nullable(),
  liftedBy: UuidSchema.nullable(),
  createdBy: UuidSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type RgExclusion = z.infer<typeof RgExclusionSchema>;

export const ActivateCoolingOffInputSchema = z.object({
  userId: UuidSchema,
  durationHours: z.number().int().min(24).max(1008),
  reason: z.string().trim().min(1),
});

export type ActivateCoolingOffInput = z.infer<typeof ActivateCoolingOffInputSchema>;

export const ActivateSelfExclusionInputSchema = z
  .object({
    userId: UuidSchema,
    isPermanent: z.boolean(),
    durationMonths: z.number().int().min(6).optional(),
    reason: z.string().trim().min(1),
    confirm: z.literal(true),
  })
  .refine((v) => v.isPermanent || v.durationMonths !== undefined, {
    message: 'durationMonths (>= 6) is required unless isPermanent is true',
    path: ['durationMonths'],
  });

export type ActivateSelfExclusionInput = z.infer<typeof ActivateSelfExclusionInputSchema>;

export const LiftSelfExclusionInputSchema = z.object({
  userId: UuidSchema,
  reason: z.string().trim().min(1),
  confirm: z.literal(true),
});

export type LiftSelfExclusionInput = z.infer<typeof LiftSelfExclusionInputSchema>;

export const LiftCoolingOffInputSchema = z.object({
  userId: UuidSchema,
  reason: z.string().trim().min(1),
});

export type LiftCoolingOffInput = z.infer<typeof LiftCoolingOffInputSchema>;

export const rgExclusionContract = {
  activateCoolingOff: oc
    .route({ method: 'POST', path: '/compliance/players/{userId}/cooling-off' })
    .input(ActivateCoolingOffInputSchema)
    .output(RgExclusionSchema),

  activateSelfExclusion: oc
    .route({ method: 'POST', path: '/compliance/players/{userId}/self-exclusion' })
    .input(ActivateSelfExclusionInputSchema)
    .output(RgExclusionSchema),

  liftSelfExclusion: oc
    .route({ method: 'POST', path: '/compliance/players/{userId}/self-exclusion/lift' })
    .input(LiftSelfExclusionInputSchema)
    .output(RgExclusionSchema),

  liftCoolingOff: oc
    .route({ method: 'POST', path: '/compliance/players/{userId}/cooling-off/lift' })
    .input(LiftCoolingOffInputSchema)
    .output(RgExclusionSchema),
};
