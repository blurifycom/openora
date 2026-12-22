import { eq, and, gt, asc } from 'drizzle-orm';
import { cached } from '@openora/core/server';
import { DEFAULT_LOCALE } from '../../contract/index.js';
import {
  bannerConfiguration as bannerConfigurationTable,
  bannerSchedule as bannerScheduleTable,
  bannerImage as bannerImageTable,
} from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import {
  currentPublicBannerCacheEpoch,
  CMS_CACHE_TTL_MS,
  publicBannerCacheKey,
} from '../shared/public-banner-cache-key.js';

export async function getPublicBanner(deps: CmsDeps, placement: string, locale = DEFAULT_LOCALE) {
  const epoch = await currentPublicBannerCacheEpoch(deps.cache, placement);
  const windows = await cached(
    deps.cache,
    `cms:banner-placement:${placement}:${epoch}:windows`,
    CMS_CACHE_TTL_MS,
    async () => {
      const rows = await deps.drizzle.db
        .select({
          id: bannerConfigurationTable.id,
          layout: bannerConfigurationTable.layout,
          startsAt: bannerScheduleTable.startsAt,
          endsAt: bannerScheduleTable.endsAt,
        })
        .from(bannerScheduleTable)
        .innerJoin(
          bannerConfigurationTable,
          eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
        )
        .where(
          and(
            eq(bannerConfigurationTable.placement, placement),
            gt(bannerScheduleTable.endsAt, new Date()),
          ),
        )
        .orderBy(asc(bannerScheduleTable.startsAt));
      return rows.map(({ startsAt, endsAt, ...record }) => ({
        ...record,
        startsAtMs: startsAt.getTime(),
        endsAtMs: endsAt.getTime(),
      }));
    },
  );
  const now = Date.now();
  const scheduled = windows.find(({ startsAtMs, endsAtMs }) => startsAtMs <= now && now < endsAtMs);

  return cached(
    deps.cache,
    publicBannerCacheKey(placement, epoch, scheduled?.id ?? 'default', locale),
    CMS_CACHE_TTL_MS,
    async () => {
      const activeConfig =
        scheduled ??
        (
          await deps.drizzle.db
            .select({
              id: bannerConfigurationTable.id,
              layout: bannerConfigurationTable.layout,
            })
            .from(bannerConfigurationTable)
            .where(
              and(
                eq(bannerConfigurationTable.placement, placement),
                eq(bannerConfigurationTable.isDefault, true),
              ),
            )
        )[0];

      if (!activeConfig) {
        return null;
      }

      const images = await deps.drizzle.db
        .select()
        .from(bannerImageTable)
        .where(eq(bannerImageTable.bannerConfigurationId, activeConfig.id))
        .orderBy(asc(bannerImageTable.sortOrder));

      const localeRowBySlot = new Map(
        images.filter((i) => i.locale === locale).map((i) => [i.sortOrder, i]),
      );
      const baseRows = images.filter((i) => i.locale === DEFAULT_LOCALE);

      const slots = baseRows
        .map((base) => {
          const resolved = localeRowBySlot.get(base.sortOrder) ?? base;
          return {
            sortOrder: base.sortOrder,
            desktopImageUrl: resolved.desktopImageUrl,
            mobileImageUrl: resolved.mobileImageUrl,
            linkUrl: resolved.linkUrl,
            desktopImageSizeBytes: resolved.desktopImageSizeBytes,
            mobileImageSizeBytes: resolved.mobileImageSizeBytes,
          };
        })
        .sort((a, b) => a.sortOrder - b.sortOrder);

      return { placement, layout: activeConfig.layout, slots };
    },
  );
}
