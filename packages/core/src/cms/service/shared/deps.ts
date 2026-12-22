import type { CacheAdapter, BannerImageCountBoundsOverrides } from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';

export type CmsDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  cache?: CacheAdapter;
  allowedBannerImageHosts: readonly string[];
  bannerImageCountBounds: BannerImageCountBoundsOverrides;
};

export function createCmsDeps(
  drizzle: DrizzleService,
  events: EventBus,
  cache?: CacheAdapter,
  allowedBannerImageHosts: readonly string[] = [],
  bannerImageCountBounds: BannerImageCountBoundsOverrides = {},
): CmsDeps {
  return { drizzle, events, cache, allowedBannerImageHosts, bannerImageCountBounds };
}
