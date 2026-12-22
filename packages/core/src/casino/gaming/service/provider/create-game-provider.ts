import { type DrizzleTx } from '@openora/core/server';
import { eq, and, ne, inArray } from 'drizzle-orm';
import { type GameProviderAggregatorMapping, isAllowedHost } from '@openora/core/contracts';
import { findOneOrThrow, uniqueConstraintName } from '@openora/core/server';
import {
  type CatalogActor,
  mappingsByProviderIds,
  pendingReviewCountsByProviderIds,
  markCategoriesRankDirtyForProviders,
} from '../../../shared/game-catalog.js';
import type { CreateProviderInput, UpdateProviderInput } from '../../contract/index.js';
import { gameProvider, gameProviderAggregatorMapping, game } from '../../schema/index.js';
import type { GameProviderDeps } from '../shared/deps.js';
import { providerSnapshot, toProviderDetail } from '../shared/shared.mappers.js';
import {
  GameProviderSlugTakenError,
  GameProviderNotFoundError,
  GameProviderVendorIdTakenError,
  GameProviderLogoHostNotAllowedError,
  GameProviderMappingInUseError,
} from './provider.errors.js';

export function isMappingConstraint(name: string | null) {
  return (
    name === 'game_provider_aggregator_mapping_provider_aggregator_key' ||
    name === 'game_provider_aggregator_mapping_aggregator_vendor_id_key'
  );
}

export async function createGameProvider(
  deps: GameProviderDeps,
  {
    slug,
    name,
    aggregatorMappings = [],
    logoUrl,
    metadata,
    actorId,
    ip,
    userAgent,
  }: CreateProviderInput & CatalogActor,
) {
  let outcome: {
    record: typeof gameProvider.$inferSelect;
    mappings: GameProviderAggregatorMapping[];
  };
  try {
    outcome = await deps.drizzle.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: gameProvider.id })
        .from(gameProvider)
        .where(eq(gameProvider.slug, slug))
        .limit(1);
      if (existing) {
        throw new GameProviderSlugTakenError();
      }
      const created = findOneOrThrow(
        await tx
          .insert(gameProvider)
          .values({ slug, name, logoUrl: logoUrl ?? null, metadata: metadata ?? null })
          .returning(),
        new GameProviderNotFoundError(slug),
      );
      if (aggregatorMappings.length > 0) {
        await tx.insert(gameProviderAggregatorMapping).values(
          aggregatorMappings.map((mapping) => ({
            providerId: created.id,
            ...mapping,
          })),
        );
      }
      const mappings = (await mappingsByProviderIds(tx, [created.id])).get(created.id) ?? [];
      await deps.events.emitInTransaction(tx, 'gaming.provider.created', {
        providerId: created.id,
        ...providerSnapshot(created, mappings),
        actorId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      return { record: created, mappings };
    });
  } catch (error) {
    const constraint = uniqueConstraintName(error);
    if (constraint === 'game_provider_slug_key') {
      throw new GameProviderSlugTakenError();
    }
    if (isMappingConstraint(constraint)) {
      throw new GameProviderVendorIdTakenError();
    }
    throw error;
  }
  return toProviderDetail(outcome.record, outcome.mappings, 0);
}

type AggregatorMappings = NonNullable<UpdateProviderInput['aggregatorMappings']>;

async function assertDroppedMappingsUnused(
  tx: DrizzleTx,
  id: string,
  existingMappings: readonly Pick<AggregatorMappings[number], 'aggregator'>[],
  aggregatorMappings: AggregatorMappings,
) {
  const retained = new Set(aggregatorMappings.map((mapping) => mapping.aggregator));
  const removed = existingMappings
    .map((mapping) => mapping.aggregator)
    .filter((aggregator) => !retained.has(aggregator));
  if (removed.length > 0) {
    const [inUse] = await tx
      .select({ aggregator: game.aggregator })
      .from(game)
      .where(and(eq(game.providerId, id), inArray(game.aggregator, removed)))
      .limit(1);
    if (inUse) {
      throw new GameProviderMappingInUseError(id, inUse.aggregator);
    }
  }
}

async function replaceProviderMappings(
  tx: DrizzleTx,
  id: string,
  aggregatorMappings: AggregatorMappings,
) {
  await tx
    .delete(gameProviderAggregatorMapping)
    .where(eq(gameProviderAggregatorMapping.providerId, id));
  if (aggregatorMappings.length > 0) {
    await tx.insert(gameProviderAggregatorMapping).values(
      aggregatorMappings.map((mapping) => ({
        providerId: id,
        ...mapping,
      })),
    );
  }
}

export async function updateGameProvider(
  deps: GameProviderDeps,
  {
    id,
    actorId,
    ip,
    userAgent,
    aggregatorMappings,
    ...patchInput
  }: UpdateProviderInput & CatalogActor,
) {
  if (patchInput.customLogoUrl !== undefined && patchInput.customLogoUrl !== null) {
    const host = new URL(patchInput.customLogoUrl).hostname;
    if (!isAllowedHost(host, deps.allowedLogoHosts)) {
      throw new GameProviderLogoHostNotAllowedError(host);
    }
  }
  const outcome = await deps.drizzle.db
    .transaction(async (tx) => {
      const existing = findOneOrThrow(
        await tx.select().from(gameProvider).where(eq(gameProvider.id, id)).limit(1).for('update'),
        new GameProviderNotFoundError(id),
      );
      const existingMappings = (await mappingsByProviderIds(tx, [id])).get(existing.id) ?? [];
      const pendingReviewCount =
        (await pendingReviewCountsByProviderIds(tx, [existing.id])).get(existing.id) ?? 0;
      if (patchInput.slug !== undefined && patchInput.slug !== existing.slug) {
        const [clash] = await tx
          .select({ id: gameProvider.id })
          .from(gameProvider)
          .where(and(eq(gameProvider.slug, patchInput.slug), ne(gameProvider.id, id)))
          .limit(1);
        if (clash) {
          throw new GameProviderSlugTakenError();
        }
      }
      const patch: Partial<typeof gameProvider.$inferInsert> = { ...patchInput };
      const hasProviderChanges = Object.values(patch).some((value) => value !== undefined);
      const replaceMappings = aggregatorMappings !== undefined;
      if (!hasProviderChanges && !replaceMappings) {
        return { result: toProviderDetail(existing, existingMappings, pendingReviewCount) };
      }
      if (replaceMappings) {
        await assertDroppedMappingsUnused(tx, id, existingMappings, aggregatorMappings);
      }
      const next = findOneOrThrow(
        await tx
          .update(gameProvider)
          .set(replaceMappings ? { ...patch, updatedAt: new Date() } : patch)
          .where(eq(gameProvider.id, id))
          .returning(),
        new GameProviderNotFoundError(id),
      );
      if (patch.isActive !== undefined && patch.isActive !== existing.isActive) {
        await markCategoriesRankDirtyForProviders(tx, [id]);
      }
      if (replaceMappings) {
        await replaceProviderMappings(tx, id, aggregatorMappings);
      }
      const persistedMappings = replaceMappings
        ? ((await mappingsByProviderIds(tx, [id])).get(id) ?? [])
        : existingMappings;
      await deps.events.emitInTransaction(tx, 'gaming.provider.updated', {
        providerId: id,
        actorId,
        before: providerSnapshot(existing, existingMappings),
        after: providerSnapshot(next, persistedMappings),
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      return { result: toProviderDetail(next, persistedMappings, pendingReviewCount) };
    })
    .catch((error: unknown) => {
      if (isMappingConstraint(uniqueConstraintName(error))) {
        throw new GameProviderVendorIdTakenError();
      }
      if (uniqueConstraintName(error) === 'game_provider_slug_key') {
        throw new GameProviderSlugTakenError();
      }
      throw error;
    });
  return outcome.result;
}
