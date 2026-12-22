import type { WagerWeightProfileDetail } from '../../contract/index.js';
import { promoWeightProfile, promoWeight } from '../../schema/index.js';

type ProfileRow = typeof promoWeightProfile.$inferSelect;

type WeightRow = typeof promoWeight.$inferSelect;

export const toWeight = (row: WeightRow) => ({
  id: row.id,
  scope: row.scope,
  scopeRef: row.scopeRef,
  contributionPercent: row.contributionPercent,
  createdAt: row.createdAt.toISOString(),
});

export const contributionOf = (row: ProfileRow) => ({
  contributionMode: row.contributionMode,
  referenceEdge: row.referenceEdge,
  version: row.version,
});

export const toDetail = (
  row: ProfileRow,
  weights: WagerWeightProfileDetail['weights'],
): WagerWeightProfileDetail => ({
  id: row.id,
  name: row.name,
  ...contributionOf(row),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  weights,
});
