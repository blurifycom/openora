import { eq, sql, and, lte, gt, inArray, asc } from 'drizzle-orm';
import { DEFAULT_LOCALE } from '../../contract/index.js';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
  bannerSchedule as bannerScheduleTable,
} from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { toPlacementSummary } from './to-placement-summary.js';

function selectScheduledNow(deps: CmsDeps, now: Date) {
  return deps.drizzle.db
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
    );
}

async function latestUpdatedByPlacement(deps: CmsDeps, placements: string[]) {
  const rows = placements.length
    ? await deps.drizzle.db
        .select({
          placement: bannerConfigurationTable.placement,
          updatedAt: sql<string>`max(${bannerConfigurationTable.updatedAt})`,
        })
        .from(bannerConfigurationTable)
        .where(inArray(bannerConfigurationTable.placement, placements))
        .groupBy(bannerConfigurationTable.placement)
    : [];
  return new Map(rows.map((row) => [row.placement, new Date(row.updatedAt)]));
}

export async function listBannerPlacements(deps: CmsDeps) {
  const [placementRows, defaultRows, scheduledRows] = await Promise.all([
    deps.drizzle.db
      .selectDistinct({ placement: bannerConfigurationTable.placement })
      .from(bannerConfigurationTable),
    deps.drizzle.db
      .select()
      .from(bannerConfigurationTable)
      .where(eq(bannerConfigurationTable.isDefault, true)),
    selectScheduledNow(deps, new Date()),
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

  const latestUpdated = await latestUpdatedByPlacement(
    deps,
    placementRows.map((r) => r.placement).filter((p) => !defaultByPlacement.has(p)),
  );

  return placementRows.map(({ placement }) => {
    const defaultRow = defaultByPlacement.get(placement);
    return {
      ...toPlacementSummary(deps, {
        placement,
        defaultRow,
        images: (defaultRow && imagesByConfig.get(defaultRow.id)) ?? [],
        updatedAt: latestUpdated.get(placement) ?? new Date(0),
      }),
      scheduledConfiguration: scheduledByPlacement.get(placement) ?? null,
    };
  });
}
