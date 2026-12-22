import type { CacheAdapter, BannerImageCountBoundsOverrides } from '@openora/core/contracts';
import type { DrizzleService, EventBus } from '@openora/core/server';

export type CmsDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  cache?: CacheAdapter;
  allowedBannerImageHosts: readonly string[];
  bannerImageCountBounds: BannerImageCountBoundsOverrides;
};
