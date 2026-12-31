import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { type AuditWritePort, type Uuid } from '@openora/core/contracts';
import {
  findOneOrThrow,
  makeConflictError,
  makeNotFoundError,
  type DrizzleService,
  type DrizzleTx,
} from '@openora/core/server';
import { promoOffer, promoWeight, promoWeightProfile } from '../schema/index.js';
import type {
  CreateWagerWeightProfileInput,
  ListWagerWeightProfilesInput,
  SetWagerWeightsInput,
  WagerWeightProfileDetail,
} from '../contract/index.js';
import { DEFAULT_WEIGHT_PROFILE_NAME } from './grant.service.js';

export const WagerWeightProfileNameTakenError = makeConflictError(
  'WagerWeightProfileNameTakenError',
  'a wagering weight profile already goes by that name',
);

export const DefaultWeightProfileArchiveError = makeConflictError(
  'DefaultWeightProfileArchiveError',
  'the default wagering weight profile cannot be archived',
);

export const WeightProfileInUseError = makeConflictError(
  'WeightProfileInUseError',
  'a draft, active or paused offer uses this wagering weight profile',
);

export const WeightProfileArchivedError = makeConflictError(
  'WeightProfileArchivedError',
  'an archived wagering weight profile is read-only; restore it first',
);

export const WeightProfileNotFoundError = makeNotFoundError('WagerWeightProfile');

export class WeightService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly audit: AuditWritePort,
  ) {}

  async list(input?: ListWagerWeightProfilesInput): Promise<WagerWeightProfileDetail[]> {
    const rows = await this.drizzle.db
      .select({ profile: promoWeightProfile, weight: promoWeight })
      .from(promoWeightProfile)
      .leftJoin(promoWeight, eq(promoWeight.profileId, promoWeightProfile.id))
      .where(input?.includeArchived ? undefined : isNull(promoWeightProfile.archivedAt))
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

  async create(
    adminId: Uuid,
    input: CreateWagerWeightProfileInput,
  ): Promise<WagerWeightProfileDetail> {
    return this.drizzle.db.transaction(async (tx) => {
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
      await this.audit.recordInTransaction(tx, {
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

  async set(adminId: Uuid, input: SetWagerWeightsInput): Promise<WagerWeightProfileDetail> {
    return this.drizzle.db.transaction(async (tx) => {
      const profile = await this.lockProfile(tx, input.id);
      if (profile.archivedAt) {
        throw new WeightProfileArchivedError();
      }

      const before = await tx
        .select()
        .from(promoWeight)
        .where(eq(promoWeight.profileId, profile.id));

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

      await this.audit.recordInTransaction(tx, {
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

  async archive(adminId: Uuid, id: Uuid): Promise<WagerWeightProfileDetail> {
    return this.drizzle.db.transaction(async (tx) => {
      const profile = await this.lockProfile(tx, id);
      if (profile.archivedAt) {
        return this.detailOf(tx, profile);
      }
      if (profile.name === DEFAULT_WEIGHT_PROFILE_NAME) {
        throw new DefaultWeightProfileArchiveError();
      }
      const [blocking] = await tx
        .select({ id: promoOffer.id })
        .from(promoOffer)
        .where(
          and(
            ne(promoOffer.status, 'archived'),
            sql`lower(${promoOffer.terms} ->> 'weightProfileId') = ${profile.id}`,
          ),
        )
        .limit(1);
      if (blocking) {
        throw new WeightProfileInUseError();
      }
      return this.setArchivedAt(tx, { adminId, profile, archivedAt: new Date() });
    });
  }

  async restore(adminId: Uuid, id: Uuid): Promise<WagerWeightProfileDetail> {
    return this.drizzle.db.transaction(async (tx) => {
      const profile = await this.lockProfile(tx, id);
      if (!profile.archivedAt) {
        return this.detailOf(tx, profile);
      }
      return this.setArchivedAt(tx, { adminId, profile, archivedAt: null });
    });
  }

  private async lockProfile(tx: DrizzleTx, id: Uuid) {
    const rows = await tx
      .select()
      .from(promoWeightProfile)
      .where(eq(promoWeightProfile.id, id))
      .for('update');
    return findOneOrThrow(rows, new WeightProfileNotFoundError(id));
  }

  private async setArchivedAt(
    tx: DrizzleTx,
    {
      adminId,
      profile,
      archivedAt,
    }: { adminId: Uuid; profile: ProfileRow; archivedAt: Date | null },
  ) {
    const rows = await tx
      .update(promoWeightProfile)
      .set({ archivedAt })
      .where(eq(promoWeightProfile.id, profile.id))
      .returning();
    const saved = findOneOrThrow(rows, new WeightProfileNotFoundError(profile.id));
    await this.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: archivedAt ? 'promo.weight_profile.archived' : 'promo.weight_profile.restored',
      resourceType: 'promo_weight_profile',
      resourceId: profile.id,
      before: { name: profile.name, archivedAt: profile.archivedAt?.toISOString() ?? null },
      after: { name: saved.name, archivedAt: saved.archivedAt?.toISOString() ?? null },
    });
    return this.detailOf(tx, saved);
  }

  private async detailOf(tx: DrizzleTx, profile: ProfileRow) {
    const weights = await tx
      .select()
      .from(promoWeight)
      .where(eq(promoWeight.profileId, profile.id))
      .orderBy(asc(promoWeight.scope), asc(promoWeight.scopeRef));
    return toDetail(profile, weights.map(toWeight));
  }
}

type ProfileRow = typeof promoWeightProfile.$inferSelect;
type WeightRow = typeof promoWeight.$inferSelect;

const toWeight = (row: WeightRow) => ({
  id: row.id,
  scope: row.scope,
  scopeRef: row.scopeRef,
  contributionPercent: row.contributionPercent,
  createdAt: row.createdAt.toISOString(),
});

const contributionOf = (row: ProfileRow) => ({
  contributionMode: row.contributionMode,
  referenceEdge: row.referenceEdge,
  version: row.version,
});

const toDetail = (
  row: ProfileRow,
  weights: WagerWeightProfileDetail['weights'],
): WagerWeightProfileDetail => ({
  id: row.id,
  name: row.name,
  ...contributionOf(row),
  archivedAt: row.archivedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  weights,
});
