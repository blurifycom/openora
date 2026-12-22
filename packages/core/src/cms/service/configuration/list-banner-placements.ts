import { eq, sql, and, lte, gt, inArray, asc } from 'drizzle-orm';
import { DEFAULT_LOCALE } from '../../contract/index.js';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
  bannerSchedule as bannerScheduleTable,
} from '../../schema/index.js';
import { toBannerImage } from '../image/image.mappers.js';
import type { CmsDeps } from '../shared/deps.js';
import { toBannerConfiguration } from './configuration.mappers.js';
import { imageCountBoundsFor } from './image-count-bounds-for.js';

export async function listBannerPlacements(deps: CmsDeps) {
  const now = new Date();
  const [placementRows, defaultRows, scheduledRows] = await Promise.all([
    deps.drizzle.db
      .selectDistinct({ placement: bannerConfigurationTable.placement })
      .from(bannerConfigurationTable),
    deps.drizzle.db
      .select()
      .from(bannerConfigurationTable)
      .where(eq(bannerConfigurationTable.isDefault, true)),
    deps.drizzle.db
      .select({
        id: bannerConfigurationTable.id,
        placement: bannerConfigurationTable.placement,
        layout: bannerConfigurationTable.layout,
        slotCount: sql<number>`count(${bannerImageTable.id})::int`,
      })
      .from(bannerScheduleTable)
      .innerJoin(
        bannerConfigurationTable,
        eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
      )
      .leftJoin(
        bannerImageTable,
        and(
          eq(bannerImageTable.bannerConfigurationId, bannerConfigurationTable.id),
          eq(bannerImageTable.locale, DEFAULT_LOCALE),
        ),
      )
      .where(and(lte(bannerScheduleTable.startsAt, now), gt(bannerScheduleTable.endsAt, now)))
      .groupBy(
        bannerConfigurationTable.id,
        bannerConfigurationTable.placement,
        bannerConfigurationTable.layout,
      ),
  ]);

  const scheduledByPlacement = new Map(
    scheduledRows.map(({ placement, ...summary }) => [placement, summary]),
  );
  const defaultByPlacement = new Map(defaultRows.map((r) => [r.placement, r]));

  const defaultIds = defaultRows.map((r) => r.id);
  const defaultImages = defaultIds.length
    ? await deps.drizzle.db
        .select()
        .from(bannerImageTable)
        .where(inArray(bannerImageTable.bannerConfigurationId, defaultIds))
        .orderBy(asc(bannerImageTable.sortOrder))
    : [];
  const imagesByConfig = new Map<string, typeof defaultImages>();
  for (const image of defaultImages) {
    const list = imagesByConfig.get(image.bannerConfigurationId) ?? [];
    list.push(image);
    imagesByConfig.set(image.bannerConfigurationId, list);
  }

  const nonDefaultPlacements = placementRows
    .map((r) => r.placement)
    .filter((p) => !defaultByPlacement.has(p));
  const latestUpdatedByPlacement = new Map<string, Date>();
  if (nonDefaultPlacements.length > 0) {
    const rows = await deps.drizzle.db
      .select({
        placement: bannerConfigurationTable.placement,
        updatedAt: sql<string>`max(${bannerConfigurationTable.updatedAt})`,
      })
      .from(bannerConfigurationTable)
      .where(inArray(bannerConfigurationTable.placement, nonDefaultPlacements))
      .groupBy(bannerConfigurationTable.placement);
    for (const row of rows) {
      latestUpdatedByPlacement.set(row.placement, new Date(row.updatedAt));
    }
  }

  return placementRows.map(({ placement }) => {
    const defaultRow = defaultByPlacement.get(placement);
    const scheduledConfiguration = scheduledByPlacement.get(placement) ?? null;
    if (defaultRow) {
      return {
        placement,
        scheduledConfiguration,
        defaultConfigurationId: defaultRow.id,
        defaultConfiguration: toBannerConfiguration(
          defaultRow,
          (imagesByConfig.get(defaultRow.id) ?? []).map(toBannerImage),
          imageCountBoundsFor(deps, defaultRow),
        ),
        updatedAt: defaultRow.updatedAt.toISOString(),
      };
    }
    const updatedAt = latestUpdatedByPlacement.get(placement) ?? new Date(0);
    return {
      placement,
      scheduledConfiguration,
      defaultConfigurationId: null,
      defaultConfiguration: null,
      updatedAt: updatedAt.toISOString(),
    };
  });
}
