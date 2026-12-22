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

  const profiles = new Map(rows.map(({ profile }) => [profile.id, profile]));
  return [...profiles.values()].map((profile) =>
    toDetail(
      profile,
      rows.flatMap(({ weight }) => (weight?.profileId === profile.id ? [toWeight(weight)] : [])),
    ),
  );
}
