import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  decimal,
  integer,
  timestamp,
  check,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  WAGER_CONTRIBUTION_MODES,
  type WagerContributionMode,
  REFERENCE_EDGE_PRECISION,
  REFERENCE_EDGE_SCALE,
  CONTRIBUTION_PERCENT_PRECISION,
  CONTRIBUTION_PERCENT_SCALE,
} from '@openora/core/contracts';
import { WAGER_WEIGHT_SCOPES, type WagerWeightScope } from '../contract/index.js';

export const promoWeightScopeEnum = pgEnum('promo_weight_scope', WAGER_WEIGHT_SCOPES);

export const promoContributionModeEnum = pgEnum(
  'promo_contribution_mode',
  WAGER_CONTRIBUTION_MODES,
);

export const promoWeightProfile = pgTable(
  'promo_weight_profile',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull().unique(),
    contributionMode: promoContributionModeEnum()
      .$type<WagerContributionMode>()
      .notNull()
      .default('flat'),
    referenceEdge: decimal({ precision: REFERENCE_EDGE_PRECISION, scale: REFERENCE_EDGE_SCALE }),
    version: integer().notNull().default(1),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    check(
      'promo_weight_profile_reference_edge_matches_mode',
      sql`(${t.contributionMode} = 'house_edge') = (${t.referenceEdge} is not null) AND (${t.referenceEdge} is null OR (${t.referenceEdge} > 0 AND ${t.referenceEdge} <= 1))`,
    ),
  ],
);

export const promoWeight = pgTable(
  'promo_weight',
  {
    id: uuid().primaryKey().defaultRandom(),
    profileId: uuid()
      .notNull()
      .references(() => promoWeightProfile.id, { onDelete: 'cascade' }),
    scope: promoWeightScopeEnum().$type<WagerWeightScope>().notNull(),
    scopeRef: text(),
    contributionPercent: decimal({
      precision: CONTRIBUTION_PERCENT_PRECISION,
      scale: CONTRIBUTION_PERCENT_SCALE,
    }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('promo_weight_profile_id_scope_scope_ref_idx').on(t.profileId, t.scope, t.scopeRef),
    uniqueIndex('promo_weight_profile_id_default_idx')
      .on(t.profileId)
      .where(sql`${t.scope} = 'default'`),
    check(
      'promo_weight_contribution_percent_range',
      sql`${t.contributionPercent} >= 0 AND ${t.contributionPercent} <= 100`,
    ),
  ],
);

export type PromoWeightProfile = typeof promoWeightProfile.$inferSelect;

export type PromoWeight = typeof promoWeight.$inferSelect;
