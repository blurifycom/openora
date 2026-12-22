import type { Uuid } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import type { bannerConfiguration } from '../../schema/index.js';
import { findBannerConfiguration } from '../configuration/find-banner-configuration.js';

const bannerConfigurationCreateLockKey = (placement: string) =>
  `cms:banner-configuration-create:${placement}`;

const bannerScheduleLockKey = (placement: string) => `cms:banner-schedule:${placement}`;

const bannerConfigurationMutationLockKey = (bannerConfigurationId: Uuid) =>
  `cms:banner-configuration:${bannerConfigurationId}`;

const bannerImageUrlLockKey = (url: string) => `cms:banner-image-url:${url}`;

async function withBannerImageUrlLocks<T>(
  tx: DrizzleTx,
  urls: readonly string[],
  fn: () => Promise<T>,
) {
  const lockKeys = [...new Set(urls)].toSorted().map(bannerImageUrlLockKey);
  const locked = lockKeys.reduceRight<() => Promise<T>>(
    (next, key) => () => withAdvisoryXactLock(tx, key, next),
    fn,
  );
  return locked();
}

async function withPlacementScheduleLock<T>(
  tx: DrizzleTx,
  id: string,
  run: (configuration: typeof bannerConfiguration.$inferSelect) => Promise<T>,
) {
  const { placement } = await findBannerConfiguration(tx, id);
  return withAdvisoryXactLock(tx, bannerScheduleLockKey(placement), async () =>
    run(await findBannerConfiguration(tx, id)),
  );
}

export const locks = {
  bannerConfigurationCreateLockKey,
  bannerScheduleLockKey,
  bannerConfigurationMutationLockKey,
  withBannerImageUrlLocks,
  withPlacementScheduleLock,
};
