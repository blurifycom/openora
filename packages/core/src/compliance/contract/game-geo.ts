import * as z from 'zod';
import {
  BoundedReasonSchema,
  CountryCodeSchema,
  GameBulkIdsSchema,
  GameBulkTargetFieldsSchema,
  GeoRuleSourceSchema,
  NonEmptyReasonSchema,
  PageQuerySchema,
  TimestampSchema,
  UuidSchema,
  gameBulkTargetRefinement,
  hasGameBulkTarget,
  paginated,
} from '@openora/core/contracts';
import { GeoRuleCountryCodesSchema } from './shared.js';
import { oc } from '@orpc/contract';

export const GameGeoRuleSchema = z.object({
  id: UuidSchema,
  gameId: UuidSchema,
  countryCode: CountryCodeSchema,
  reason: NonEmptyReasonSchema,
  source: GeoRuleSourceSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type GameGeoRule = z.infer<typeof GameGeoRuleSchema>;

export const UpsertGameGeoRulesInputSchema = GameGeoRuleSchema.pick({
  gameId: true,
  reason: true,
}).extend({ countryCodes: GeoRuleCountryCodesSchema });

export type UpsertGameGeoRulesInput = z.infer<typeof UpsertGameGeoRulesInputSchema>;

export const DeleteGameGeoRulesInputSchema = GameGeoRuleSchema.pick({
  gameId: true,
  reason: true,
}).extend({ countryCodes: GeoRuleCountryCodesSchema });

export type DeleteGameGeoRulesInput = z.infer<typeof DeleteGameGeoRulesInputSchema>;

export const ListGameGeoRulesInputSchema = PageQuerySchema.extend({
  gameIds: z.array(UuidSchema).min(1).max(100).optional(),
});

export type ListGameGeoRulesInput = z.infer<typeof ListGameGeoRulesInputSchema>;

export const BulkGameGeoRuleInputSchema = GameBulkTargetFieldsSchema.extend({
  countryCode: CountryCodeSchema,
  reason: BoundedReasonSchema,
}).refine(hasGameBulkTarget, gameBulkTargetRefinement);

export type BulkGameGeoRuleInput = z.infer<typeof BulkGameGeoRuleInputSchema>;

export const BulkRestrictGameGeoRulesOutputSchema = z.object({
  changed: z.number().int().nonnegative(),
  unchanged: z.number().int().nonnegative(),
  notFound: GameBulkIdsSchema,
});

export type BulkRestrictGameGeoRulesOutput = z.infer<typeof BulkRestrictGameGeoRulesOutputSchema>;

export const BulkUnrestrictGameGeoRulesOutputSchema = BulkRestrictGameGeoRulesOutputSchema.extend({
  stillBlockedByProvider: z.number().int().nonnegative(),
  globallyBlocked: z.boolean(),
});

export type BulkUnrestrictGameGeoRulesOutput = z.infer<
  typeof BulkUnrestrictGameGeoRulesOutputSchema
>;

export const gameGeoContract = {
  upsertGameGeoRules: oc
    .route({ method: 'PUT', path: '/compliance/game-geo-rules/{gameId}' })
    .input(UpsertGameGeoRulesInputSchema)
    .output(z.array(GameGeoRuleSchema)),

  deleteGameGeoRules: oc
    .route({ method: 'DELETE', path: '/compliance/game-geo-rules/{gameId}' })
    .input(DeleteGameGeoRulesInputSchema)
    .output(z.array(GameGeoRuleSchema)),

  listGameGeoRules: oc
    .route({ method: 'GET', path: '/compliance/game-geo-rules' })
    .input(ListGameGeoRulesInputSchema)
    .output(paginated(GameGeoRuleSchema)),

  bulkRestrictGameGeoRules: oc
    .route({ method: 'POST', path: '/compliance/game-geo-rules/bulk/restrict' })
    .input(BulkGameGeoRuleInputSchema)
    .output(BulkRestrictGameGeoRulesOutputSchema),

  bulkUnrestrictGameGeoRules: oc
    .route({ method: 'POST', path: '/compliance/game-geo-rules/bulk/unrestrict' })
    .input(BulkGameGeoRuleInputSchema)
    .output(BulkUnrestrictGameGeoRulesOutputSchema),
};
