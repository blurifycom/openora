import { and, lte, gte, sql, eq, or, notExists, asc, desc, count, inArray } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import type { DrizzleService } from '@openora/core/server';
import {
  type CmsBannersInput,
  type CmsBanners,
  CMS_BANNERS_MAX,
  CMS_BANNER_MAX_LOCALES,
} from '../../contract/index.js';
import { bannerConfiguration, bannerSchedule, bannerImage } from '../../schema/index.js';

const config = bannerConfiguration;

const placementSchedule = alias(bannerSchedule, 'placement_schedule');

const placementConfig = alias(bannerConfiguration, 'placement_config');

export type CmsBannersDeps = {
  drizzle: DrizzleService;
};

export async function listCmsBanners(
  deps: CmsBannersDeps,
  { placement }: CmsBannersInput,
  now = new Date(),
): Promise<CmsBanners> {
  const db = deps.drizzle.db;
  const coversNow = (schedule: { startsAt: AnyPgColumn; endsAt: AnyPgColumn }) =>
    and(lte(schedule.startsAt, now), gte(schedule.endsAt, now));
  const placementScheduledNow = db
    .select({ one: sql`1` })
    .from(placementSchedule)
    .innerJoin(placementConfig, eq(placementConfig.id, placementSchedule.bannerConfigurationId))
    .where(and(eq(placementConfig.placement, config.placement), coversNow(placementSchedule)));
  const rows = await db
    .select({
      bannerId: config.id,
      placement: config.placement,
      layout: config.layout,
      isDefault: config.isDefault,
      liveNow: sql<boolean>`coalesce(${or(
        coversNow(bannerSchedule),
        and(eq(config.isDefault, true), notExists(placementScheduledNow)),
      )}, false)`,
      startsAt: bannerSchedule.startsAt,
    })
    .from(config)
    .leftJoin(bannerSchedule, eq(bannerSchedule.bannerConfigurationId, config.id))
    .where(placement ? eq(config.placement, placement) : undefined)
    .orderBy(asc(config.placement), desc(config.isDefault), desc(config.createdAt), asc(config.id))
    .limit(CMS_BANNERS_MAX + 1);
  const page = rows.slice(0, CMS_BANNERS_MAX);
  const imagesOf = await imagesByConfiguration(
    deps,
    page.map((row) => row.bannerId),
  );
  return {
    banners: page.map(({ startsAt, ...row }) => ({
      ...row,
      imageCount: imagesOf.get(row.bannerId)?.count ?? 0,
      locales: imagesOf.get(row.bannerId)?.locales ?? [],
      nextStartsAt: startsAt && startsAt > now ? startsAt.toISOString() : null,
    })),
    truncated: rows.length > CMS_BANNERS_MAX,
  };
}

async function imagesByConfiguration(deps: CmsBannersDeps, ids: readonly string[]) {
  const byConfiguration = new Map<string, { count: number; locales: string[] }>();
  if (ids.length === 0) {
    return byConfiguration;
  }
  const rows = await deps.drizzle.db
    .select({
      bannerConfigurationId: bannerImage.bannerConfigurationId,
      locale: bannerImage.locale,
      count: count(),
    })
    .from(bannerImage)
    .where(inArray(bannerImage.bannerConfigurationId, [...ids]))
    .groupBy(bannerImage.bannerConfigurationId, bannerImage.locale)
    .orderBy(asc(bannerImage.locale));
  for (const { bannerConfigurationId, locale, count: images } of rows) {
    const held = byConfiguration.get(bannerConfigurationId) ?? { count: 0, locales: [] };
    byConfiguration.set(bannerConfigurationId, {
      count: held.count + images,
      locales:
        held.locales.length < CMS_BANNER_MAX_LOCALES ? [...held.locales, locale] : held.locales,
    });
  }
  return byConfiguration;
}
