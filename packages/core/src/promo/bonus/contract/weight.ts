import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  UuidSchema,
  ContributionPercentSchema,
  TimestampSchema,
  WagerContributionModeSchema,
  ReferenceEdgeSchema,
} from '@openora/core/contracts';

export const WAGER_WEIGHT_SCOPES = ['game', 'category', 'product', 'default'] as const;

export const WagerWeightScopeSchema = z.enum(WAGER_WEIGHT_SCOPES);

export type WagerWeightScope = z.infer<typeof WagerWeightScopeSchema>;

export const WagerWeightSchema = z.object({
  id: UuidSchema,
  profileId: UuidSchema,
  scope: WagerWeightScopeSchema,
  scopeRef: z.string().min(1).nullable(),
  contributionPercent: ContributionPercentSchema,
  createdAt: TimestampSchema,
});

export type WagerWeight = z.infer<typeof WagerWeightSchema>;

export const WagerWeightProfileSchema = z.object({
  id: UuidSchema,
  name: z.string().min(1).max(120),
  contributionMode: WagerContributionModeSchema,
  referenceEdge: ReferenceEdgeSchema.nullable(),
  version: z.number().int().positive(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type WagerWeightProfile = z.infer<typeof WagerWeightProfileSchema>;

export const WagerWeightProfileDetailSchema = WagerWeightProfileSchema.extend({
  weights: z.array(WagerWeightSchema.omit({ profileId: true })),
});

export type WagerWeightProfileDetail = z.infer<typeof WagerWeightProfileDetailSchema>;

const ContributionInputSchema = z.object({
  contributionMode: WagerContributionModeSchema.optional(),
  referenceEdge: ReferenceEdgeSchema.optional(),
});

const edgeMatchesMode = (v: z.infer<typeof ContributionInputSchema>) =>
  v.contributionMode === undefined
    ? v.referenceEdge === undefined
    : (v.contributionMode === 'house_edge') === (v.referenceEdge !== undefined);

const EDGE_MATCHES_MODE = 'house_edge needs a referenceEdge, and flat or an absent mode takes none';

export const CreateWagerWeightProfileInputSchema = ContributionInputSchema.extend({
  name: z.string().min(1).max(120),
}).refine(edgeMatchesMode, EDGE_MATCHES_MODE);

export type CreateWagerWeightProfileInput = z.infer<typeof CreateWagerWeightProfileInputSchema>;

export const SetWagerWeightsInputSchema = ContributionInputSchema.extend({
  id: UuidSchema,
  weights: z
    .array(
      z.object({
        scope: WagerWeightScopeSchema,
        scopeRef: z.string().min(1).nullable(),
        contributionPercent: ContributionPercentSchema,
      }),
    )
    .max(500)
    .refine(
      (rows) => rows.every((r) => (r.scope === 'default') === (r.scopeRef === null)),
      'a default row carries no reference, and every other scope needs one',
    )
    .refine(
      (rows) => new Set(rows.map((r) => `${r.scope}:${r.scopeRef ?? ''}`)).size === rows.length,
      'two rows target the same scope and reference',
    ),
}).refine(edgeMatchesMode, EDGE_MATCHES_MODE);

export type SetWagerWeightsInput = z.infer<typeof SetWagerWeightsInputSchema>;

export const weightAdminContract = {
  list: oc
    .route({ method: 'GET', path: '/backoffice/promo/weight-profiles' })
    .output(z.array(WagerWeightProfileDetailSchema)),

  create: oc
    .route({ method: 'POST', path: '/backoffice/promo/weight-profiles' })
    .input(CreateWagerWeightProfileInputSchema)
    .output(WagerWeightProfileDetailSchema),

  set: oc
    .route({ method: 'PUT', path: '/backoffice/promo/weight-profiles/{id}/weights' })
    .input(SetWagerWeightsInputSchema)
    .output(WagerWeightProfileDetailSchema),
};
