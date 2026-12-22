import type { Uuid } from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';

export const bannerConfigurationCreateLockKey = (placement: string) =>
  `cms:banner-configuration-create:${placement}`;

export const bannerScheduleLockKey = (placement: string) => `cms:banner-schedule:${placement}`;

export const bannerConfigurationMutationLockKey = (bannerConfigurationId: Uuid) =>
  `cms:banner-configuration:${bannerConfigurationId}`;

const bannerImageUrlLockKey = (url: string) => `cms:banner-image-url:${url}`;

export async function withBannerImageUrlLocks<T>(
  tx: DrizzleTx,
  urls: readonly string[],
  fn: () => Promise<T>,
) {
  const lockKeys = [...new Set(urls)].sort().map(bannerImageUrlLockKey);
  const locked = lockKeys.reduceRight<() => Promise<T>>(
    (next, key) => () => withAdvisoryXactLock(tx, key, next),
    fn,
  );
  return locked();
}
