import { eq, asc, sql, and, inArray } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock, findOneOrThrow, invalidate } from '@openora/core/server';
import type { ReorderBannerSlotsInput } from '../../contract/index.js';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import { BannerConfigurationNotFoundError } from '../configuration/configuration.errors.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { bannerConfigurationMutationLockKey } from '../shared/with-banner-image-url-locks.js';
import { BannerSlotOrderConflictError } from './image.errors.js';

export async function reorderBannerSlots(
  deps: CmsDeps,
  input: ReorderBannerSlotsInput,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const { id, slotImageIds } = input;
  const outcome = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, bannerConfigurationMutationLockKey(id), async () => {
      const configuration = findOneOrThrow(
        await tx.select().from(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id)),
        new BannerConfigurationNotFoundError(id),
      );
      const images = await tx
        .select({ id: bannerImageTable.id, sortOrder: bannerImageTable.sortOrder })
        .from(bannerImageTable)
        .where(eq(bannerImageTable.bannerConfigurationId, id))
        .orderBy(asc(bannerImageTable.sortOrder));
      const positions = [...new Set(images.map((image) => image.sortOrder))];
      const positionsById = new Map(images.map((image) => [image.id, image.sortOrder]));
      const requested = slotImageIds.map((imageId) => positionsById.get(imageId));
      if (
        requested.length !== positions.length ||
        requested.includes(undefined) ||
        new Set(requested).size !== requested.length
      ) {
        throw new BannerSlotOrderConflictError();
      }
      const changes = positions.flatMap((next, index) => {
        const previous = requested[index];
        return previous === undefined || previous === next ? [] : [{ previous, next }];
      });
      if (changes.length === 0) {
        return null;
      }
      await tx
        .update(bannerImageTable)
        .set({ sortOrder: sql`-${bannerImageTable.sortOrder} - 1` })
        .where(
          and(
            eq(bannerImageTable.bannerConfigurationId, id),
            inArray(
              bannerImageTable.sortOrder,
              changes.map(({ previous }) => previous),
            ),
          ),
        );
      const sortOrderCases = changes.map(
        ({ previous, next }) => sql`when ${-previous - 1} then ${next}::int`,
      );
      await tx
        .update(bannerImageTable)
        .set({
          sortOrder: sql`case ${bannerImageTable.sortOrder} ${sql.join(sortOrderCases, sql` `)} end`,
        })
        .where(
          and(
            eq(bannerImageTable.bannerConfigurationId, id),
            inArray(
              bannerImageTable.sortOrder,
              changes.map(({ previous }) => -previous - 1),
            ),
          ),
        );

      return { placement: configuration.placement, changes };
    }),
  );
  if (outcome) {
    await invalidate(deps.cache, publicBannerCacheEpochKey(outcome.placement));
    deps.events.emit('cms.banner.slots.reordered', {
      bannerConfigurationId: id,
      changes: outcome.changes,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
  }
  return { success: true as const };
}
