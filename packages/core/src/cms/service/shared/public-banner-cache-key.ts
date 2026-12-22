import { randomUUID } from 'node:crypto';
import { MINUTE_MS, type Uuid, type CacheAdapter } from '@openora/core/contracts';
import { cached } from '@openora/core/server';

export const CMS_CACHE_TTL_MS = MINUTE_MS;

export const publicBannerCacheEpochKey = (placement: string) =>
  `cms:banner-placement:${placement}:epoch`;

export const publicBannerCacheKey = (
  placement: string,
  epoch: string,
  activeId: Uuid | 'default',
  locale: string,
) => `cms:banner-placement:${placement}:${epoch}:${activeId}:${locale}:v3`;

export function currentPublicBannerCacheEpoch(cache: CacheAdapter | undefined, placement: string) {
  return cached(cache, publicBannerCacheEpochKey(placement), CMS_CACHE_TTL_MS, async () =>
    randomUUID(),
  );
}
