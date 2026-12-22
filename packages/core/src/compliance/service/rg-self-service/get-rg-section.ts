import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { RgSection, LimitView } from '../../contract/index.js';
import { userLimit } from '../../schema/index.js';
import { getActiveExclusions } from '../rg-exclusion/get-active-exclusions.js';
import type { RgSelfDeps } from './deps.js';
import { toLimitViews } from './to-limit-view.js';

export async function getRgSection(deps: RgSelfDeps, userId: User['id']): Promise<RgSection> {
  const [rows, exclusions] = await Promise.all([
    deps.drizzle.db.select().from(userLimit).where(eq(userLimit.userId, userId)),
    getActiveExclusions(deps.rg, userId),
  ]);
  return { limits: await toLimitViews(deps, userId, rows), ...exclusions };
}

export async function getMyLimits(deps: RgSelfDeps, userId: User['id']): Promise<LimitView[]> {
  const rows = await deps.drizzle.db.select().from(userLimit).where(eq(userLimit.userId, userId));
  return toLimitViews(deps, userId, rows);
}
