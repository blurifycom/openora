import { eq, asc } from 'drizzle-orm';
import type { WagerWeightProfileDetail } from '../../contract/index.js';
import { promoWeightProfile, promoWeight } from '../../schema/index.js';
import type { WeightDeps } from '../shared/deps.js';
import { toDetail, toWeight } from './weight.mappers.js';

export async function listWeightProfiles(deps: WeightDeps): Promise<WagerWeightProfileDetail[]> {
  const rows = await deps.drizzle.db
    .select({ profile: promoWeightProfile, weight: promoWeight })
    .from(promoWeightProfile)
    .leftJoin(promoWeight, eq(promoWeight.profileId, promoWeightProfile.id))
    .orderBy(asc(promoWeightProfile.name), asc(promoWeight.scope), asc(promoWeight.scopeRef));

  const byId = new Map<string, WagerWeightProfileDetail>();
  for (const { profile, weight } of rows) {
    const detail = byId.get(profile.id) ?? toDetail(profile, []);
    if (weight) {
      detail.weights.push(toWeight(weight));
    }
    byId.set(profile.id, detail);
  }
  return [...byId.values()];
}
