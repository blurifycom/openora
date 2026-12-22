import { eq } from 'drizzle-orm';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import { bannerConfiguration } from '../../schema/index.js';
import { BannerConfigurationNotFoundError } from './configuration.errors.js';

export async function findBannerConfiguration(db: Pick<DrizzleTx, 'select'>, id: string) {
  return findOneOrThrow(
    await db.select().from(bannerConfiguration).where(eq(bannerConfiguration.id, id)),
    new BannerConfigurationNotFoundError(id),
  );
}
