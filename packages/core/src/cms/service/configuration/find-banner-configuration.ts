import { eq } from 'drizzle-orm';
import { type DrizzleTx, findOneOrThrow, withAdvisoryXactLock } from '@openora/core/server';
import { bannerConfiguration } from '../../schema/index.js';
import { bannerScheduleLockKey } from '../shared/with-banner-image-url-locks.js';
import { BannerConfigurationNotFoundError } from './configuration.errors.js';

export async function findBannerConfiguration(db: Pick<DrizzleTx, 'select'>, id: string) {
  return findOneOrThrow(
    await db.select().from(bannerConfiguration).where(eq(bannerConfiguration.id, id)),
    new BannerConfigurationNotFoundError(id),
  );
}

export async function withPlacementScheduleLock<T>(
  tx: DrizzleTx,
  id: string,
  run: (configuration: typeof bannerConfiguration.$inferSelect) => Promise<T>,
) {
  const { placement } = await findBannerConfiguration(tx, id);
  return withAdvisoryXactLock(tx, bannerScheduleLockKey(placement), async () =>
    run(await findBannerConfiguration(tx, id)),
  );
}
