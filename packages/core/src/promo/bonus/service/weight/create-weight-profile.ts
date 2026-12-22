import type { Uuid } from '@openora/core/contracts';
import type {
  CreateWagerWeightProfileInput,
  WagerWeightProfileDetail,
} from '../../contract/index.js';
import { promoWeightProfile } from '../../schema/index.js';
import type { WeightDeps } from '../shared/deps.js';
import { WagerWeightProfileNameTakenError } from './weight.errors.js';
import { contributionOf, toDetail } from './weight.mappers.js';

export async function createWeightProfile(
  deps: WeightDeps,
  adminId: Uuid,
  input: CreateWagerWeightProfileInput,
): Promise<WagerWeightProfileDetail> {
  return deps.drizzle.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(promoWeightProfile)
      .values({
        name: input.name,
        contributionMode: input.contributionMode ?? 'flat',
        referenceEdge: input.referenceEdge ?? null,
      })
      .onConflictDoNothing({ target: promoWeightProfile.name })
      .returning();
    if (!created) {
      throw new WagerWeightProfileNameTakenError();
    }
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.weight_profile.created',
      resourceType: 'promo_weight_profile',
      resourceId: created.id,
      after: { name: created.name, ...contributionOf(created) },
    });
    return toDetail(created, []);
  });
}
