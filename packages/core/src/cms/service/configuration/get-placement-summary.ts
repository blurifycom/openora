import { and, eq, asc, sql } from 'drizzle-orm';
import { bannerConfiguration, bannerImage } from '../../schema/index.js';
import type { CmsDeps } from '../shared/deps.js';
import { toPlacementSummary } from './to-placement-summary.js';

export async function getPlacementSummary(deps: CmsDeps, placement: string) {
  const db = deps.drizzle.db;
  const [defaultRow] = await db
    .select()
    .from(bannerConfiguration)
    .where(
      and(eq(bannerConfiguration.placement, placement), eq(bannerConfiguration.isDefault, true)),
    );
  if (defaultRow) {
    const images = await db
      .select()
      .from(bannerImage)
      .where(eq(bannerImage.bannerConfigurationId, defaultRow.id))
      .orderBy(asc(bannerImage.sortOrder));
    return toPlacementSummary(deps, { placement, defaultRow, images, updatedAt: new Date() });
  }
  const [latest] = await db
    .select({ updatedAt: sql<string | null>`max(${bannerConfiguration.updatedAt})` })
    .from(bannerConfiguration)
    .where(eq(bannerConfiguration.placement, placement));
  return toPlacementSummary(deps, {
    placement,
    defaultRow,
    images: [],
    updatedAt: latest?.updatedAt ? new Date(latest.updatedAt) : new Date(),
  });
}
