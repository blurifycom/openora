import { eq, asc, sql, and, inArray } from 'drizzle-orm';
import { withAdvisoryXactLock, invalidate, type AdminCaller } from '@openora/core/server';
import type { ReorderBannerSlotsInput } from '../../contract/index.js';
import { bannerImage as bannerImageTable } from '../../schema/index.js';
import { findBannerConfiguration } from '../configuration/find-banner-configuration.js';
import type { CmsDeps } from '../shared/deps.js';
import { publicBannerCacheEpochKey } from '../shared/public-banner-cache-key.js';
import { bannerConfigurationMutationLockKey } from '../shared/with-banner-image-url-locks.js';
import { BannerSlotOrderConflictError } from './image.errors.js';
import { actorFields } from '../shared/actor-fields.js';

export async function reorderBannerSlots(
  deps: CmsDeps,
  input: ReorderBannerSlotsInput,
  actor: AdminCaller,
) {
  const { id, slotImageIds } = input;
  const outcome = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, bannerConfigurationMutationLockKey(id), async () => {
      const configuration = await findBannerConfiguration(tx, id);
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
      ...actorFields(actor),
    });
  }
  return { success: true as const };
}
