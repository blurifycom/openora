import { and, eq, or, gt } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { rgExclusion } from '../../schema/index.js';
import type { RgDeps } from '../rg-limit/deps.js';
import type { DrizzleTx } from '@openora/core/server';

export async function syncExclusionEnforcement(
  deps: RgDeps,
  userId: User['id'],
  tx: DrizzleTx,
): Promise<void> {
  const now = new Date();
  const active = await tx
    .select({ kind: rgExclusion.kind, expiresAt: rgExclusion.expiresAt })
    .from(rgExclusion)
    .where(
      and(
        eq(rgExclusion.userId, userId),
        eq(rgExclusion.status, 'active'),
        or(eq(rgExclusion.kind, 'self_exclusion'), gt(rgExclusion.expiresAt, now)),
      ),
    );
  if (active.some((e) => e.kind === 'self_exclusion')) {
    await deps.loginEnforcement.block(userId, { until: null }, tx);
    return;
  }
  const expiries = active.filter((e) => e.expiresAt).map((e) => (e.expiresAt as Date).getTime());
  if (expiries.length > 0) {
    await deps.loginEnforcement.block(userId, { until: new Date(Math.max(...expiries)) }, tx);
    return;
  }
  await deps.loginEnforcement.unblock(userId, tx);
}
