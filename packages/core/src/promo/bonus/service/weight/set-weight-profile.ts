import { eq, sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { SetWagerWeightsInput, WagerWeightProfileDetail } from '../../contract/index.js';
import { promoWeightProfile, promoWeight } from '../../schema/index.js';
import type { WeightDeps } from '../shared/deps.js';
import { WeightProfileNotFoundError } from './weight.errors.js';
import { contributionOf, toWeight, toDetail } from './weight.mappers.js';

export async function setWeightProfile(
  deps: WeightDeps,
  adminId: Uuid,
  input: SetWagerWeightsInput,
): Promise<WagerWeightProfileDetail> {
  return deps.drizzle.db.transaction(async (tx) => {
    const [profile] = await tx
      .select()
      .from(promoWeightProfile)
      .where(eq(promoWeightProfile.id, input.id))
      .for('update');
    if (!profile) {
      throw new WeightProfileNotFoundError(input.id);
    }

    const before = await tx.select().from(promoWeight).where(eq(promoWeight.profileId, profile.id));

    const [saved] = await tx
      .update(promoWeightProfile)
      .set({
        ...(input.contributionMode !== undefined
          ? {
              contributionMode: input.contributionMode,
              referenceEdge: input.referenceEdge ?? null,
            }
          : {}),
        version: sql`${promoWeightProfile.version} + 1`,
      })
      .where(eq(promoWeightProfile.id, profile.id))
      .returning();
    if (!saved) {
      throw new WeightProfileNotFoundError(input.id);
    }

    await tx.delete(promoWeight).where(eq(promoWeight.profileId, profile.id));
    const inserted =
      input.weights.length === 0
        ? []
        : await tx
            .insert(promoWeight)
            .values(input.weights.map((w) => ({ ...w, profileId: profile.id })))
            .returning();

    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.weight_profile.set',
      resourceType: 'promo_weight_profile',
      resourceId: profile.id,
      before: { ...contributionOf(profile), weights: before.map(toWeight) },
      after: { ...contributionOf(saved), weights: inserted.map(toWeight) },
    });
    return toDetail(saved, inserted.map(toWeight));
  });
}
